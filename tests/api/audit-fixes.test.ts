import { describe, it, expect, vi, beforeEach } from "vitest";

const S: any = { uid: "coach", docs: {} as Record<string, any>, batchOps: [] as any[], verified: true, grantClaimed: false, rate: true };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => S.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => S.rate }));
vi.mock("@/lib/server/coachMenu", () => ({ coachHasClient: async () => false, deleteClientMenu: async () => {} }));
vi.mock("@/lib/firebase/admin", () => {
  const ref = (path: string): any => ({ path, id: path.split("/").pop(), update: async (d: any) => { S.batchOps.push(["update", path, d]); }, get: async () => ({ exists: path in S.docs, data: () => S.docs[path], ref: ref(path) }) });
  const fs: any = {
    doc: ref, collection: (c: string) => ({ doc: (id: string) => ref(`${c}/${id}`) }),
    batch: () => ({ delete: (r: any) => S.batchOps.push(["delete", r.path]), update: (r: any, d: any) => S.batchOps.push(["update", r.path, d]), commit: async () => {} }),
    runTransaction: async (fn: any) => fn({ get: async (r: any) => r.get(), set: (r: any, d: any) => S.batchOps.push(["set", r.path, d]), update: (r: any, d: any) => S.batchOps.push(["tupdate", r.path, d]) }),
  };
  const firestore: any = () => fs; firestore.FieldValue = { delete: () => "DEL", arrayRemove: (x: any) => x, serverTimestamp: () => "TS" };
  return { admin: { firestore, auth: () => ({ verifyIdToken: async () => ({ uid: "u1", email: "Granted@x.com", email_verified: S.verified }) }) }, getAdminApp: () => {} };
});
const req = (b: unknown, h: Record<string, string> = {}) => new Request("http://x", { method: "POST", body: JSON.stringify(b), headers: h }) as any;
beforeEach(() => { S.uid = "coach"; S.docs = {}; S.batchOps = []; S.verified = true; S.rate = true; });

describe("remove-client cannot touch arbitrary users", () => {
  beforeEach(() => {
    S.docs["wings/w1"] = { ownerId: "coach", memberIds: ["coach", "client"], members: [{ uid: "coach" }, { uid: "client" }] };
    S.docs["users/coach"] = { accountType: "business", coach: { active: true, plan: "free", expiresAt: new Date(Date.now() + 86400000).toISOString() } };
    S.docs["users/stranger"] = { wingId: "other", trialStartsAt: "keep" };
  });
  it("403 for a uid that is not a member of the wing; nothing written", async () => {
    const { POST } = await import("@/app/api/coach/remove-client/route");
    const res = await POST(req({ clientId: "stranger", wingId: "w1" }));
    expect(res.status).toBe(403);
    expect(S.batchOps).toHaveLength(0);
  });
  it("coach cannot remove self", async () => {
    const { POST } = await import("@/app/api/coach/remove-client/route");
    expect((await POST(req({ clientId: "coach", wingId: "w1" }))).status).toBe(403);
  });
  it("real client is removed", async () => {
    S.docs["users/client"] = { wingIds: ["w1"], coachAccess: { active: true } };
    const { POST } = await import("@/app/api/coach/remove-client/route");
    expect((await POST(req({ clientId: "client", wingId: "w1" }))).status).toBe(200);
    expect(S.batchOps.some((o: any) => o[1] === "users/client")).toBe(true);
  });
});

describe("claim-grant needs a verified e-mail", () => {
  it("unverified address cannot claim", async () => {
    S.verified = false; S.docs["coachGrants/granted@x.com"] = { plan: "basic", months: 6 };
    const { POST } = await import("@/app/api/coach/claim-grant/route");
    const res = await POST(req({}, { authorization: "Bearer t" }));
    expect(await res.json()).toEqual({ claimed: false });
    expect(S.batchOps).toHaveLength(0);
  });
  it("verified address claims", async () => {
    S.docs["coachGrants/granted@x.com"] = { plan: "basic", months: 6 }; S.docs["users/u1"] = {};
    const { POST } = await import("@/app/api/coach/claim-grant/route");
    expect((await (await POST(req({}, { authorization: "Bearer t" }))).json()).claimed).toBe(true);
  });
});

describe("book/redeem is rate limited", () => {
  it("429 when over the attempt limit", async () => {
    S.uid = "u1"; S.rate = false; process.env.BOOK_REDEMPTION_CODE = "SECRET";
    const { POST } = await import("@/app/api/book/redeem/route");
    expect((await POST(req({ code: "SECRET" }))).status).toBe(429);
  });
});

describe("coach/repair-trial cannot extend or resurrect access", () => {
  const day = 86400000;
  const setCoach = (c: any) => { S.uid = "c1"; S.docs["users/c1"] = { coach: c }; S.batchOps = []; };
  const call = async () => (await (await (await import("@/app/api/coach/repair-trial/route")).POST(req({}))).json());
  it("repairs the genuine corruption signature once", async () => {
    setCoach({ active: false, plan: "basic", expiresAt: new Date(Date.now() + 10 * day).toISOString() });
    expect((await call()).repaired).toBe(true);
  });
  it("does not touch admin-granted plans, long expiries, expired trials, or a second repair", async () => {
    for (const c of [
      { active: false, plan: "basic", grantedBy: "admin-grant", expiresAt: new Date(Date.now() + 10 * day).toISOString() },
      { active: false, plan: "unlimited", expiresAt: new Date(Date.now() + 300 * day).toISOString() },
      { active: false, plan: "basic", expiresAt: new Date(Date.now() - day).toISOString() },
      { active: false, plan: "basic", trialRepairedAt: "x", expiresAt: new Date(Date.now() + 10 * day).toISOString() },
      { active: true, plan: "free", expiresAt: new Date(Date.now() + 10 * day).toISOString() },
    ]) { setCoach(c); expect((await call()).repaired).toBe(false); }
  });
});

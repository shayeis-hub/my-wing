import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "alice", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const prefs = () => import("@/app/api/v1/me/preferences/route");
const onb = () => import("@/app/api/v1/me/onboarding/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const getP = async (uid: string) => { as(uid); const r = await (await prefs()).GET(req("GET")); return { r, j: await r.json() }; };
const putP = async (uid: string, body: any) => { as(uid); const r = await (await prefs()).PUT(req("PUT", body)); return { r, j: await r.json() }; };

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  as("alice");
});

describe("preferences via PUT (journey sharing step)", () => {
  it("defaults stay 'share nothing' until the member explicitly saves", async () => {
    const g = await getP("alice");
    expect(Object.values(g.j.sharing).every((v) => v === false)).toBe(true);
    expect(g.j.revision).toBe(0);
    expect(st.fs.data.has("users/alice/clubPrefs/main")).toBe(false);        // reading writes nothing
  });
  it("PUT updates sharing, bumps the revision, and the change is readable afterwards", async () => {
    const r = await putP("alice", { revision: 0, sharing: { shareName: true, shareProgress: true } });
    expect(r.r.status).toBe(200);
    expect(r.j.revision).toBe(1);
    const g = await getP("alice");
    expect(g.j.sharing).toMatchObject({ shareName: true, shareProgress: true, shareMeals: false, sharePhotos: false, shareWeight: false });
    const logs = [...st.fs.data.keys()].filter((k) => k.startsWith("users/alice/consents/"));
    expect(logs).toHaveLength(2);                                            // one consent entry per real change
  });
  it("PUT behaves exactly like PATCH: stale revision 409, unknown key or bad type 400, anonymous 401", async () => {
    await putP("alice", { revision: 0, sharing: { shareName: true } });
    expect((await putP("alice", { revision: 0, sharing: { shareName: false } })).r.status).toBe(409);
    expect((await getP("alice")).j.sharing.shareName).toBe(true);
    for (const body of [{ revision: 1, sharing: { shareEverything: true } }, { revision: 1, sharing: { shareName: "yes" } }, { revision: 1 }, {}]) expect((await putP("alice", body)).r.status).toBe(400);
    as(null);
    expect((await (await prefs()).PUT(req("PUT", { revision: 1, sharing: { shareName: false } }))).status).toBe(401);
    expect((await (await prefs()).GET(req("GET"))).status).toBe(401);
  });
  it("a user can neither read nor change another user's preferences (uid comes only from the token)", async () => {
    await putP("alice", { revision: 0, sharing: { shareName: true, shareMeals: true } });
    const bob = await getP("bob");
    expect(bob.j.sharing.shareName).toBe(false); expect(bob.j.revision).toBe(0);
    expect(JSON.stringify(bob.j)).not.toContain("alice");
    const sneaky = await putP("bob", { revision: 0, uid: "alice", sharing: { shareName: false, shareMeals: false } });   // extra uid field must not redirect the write
    expect([200, 400]).toContain(sneaky.r.status);
    expect((await getP("alice")).j.sharing).toMatchObject({ shareName: true, shareMeals: true });
    expect(st.fs.data.get("users/alice/clubPrefs/main").revision).toBe(1);
  });
  it("the onboarding sharing step alone never changes preferences", async () => {
    as("admin1"); await (await grants()).POST(req("POST", { uid: "alice", type: "membership", active: true }));
    as("alice");
    const r = await (await onb()).PUT(req("PUT", { step: "sharing" }));
    expect(r.status).toBe(200);
    expect(st.fs.data.has("users/alice/clubPrefs/main")).toBe(false);
    expect([...st.fs.data.keys()].some((k) => k.startsWith("users/alice/consents/"))).toBe(false);
    expect((await getP("alice")).j.sharing.shareName).toBe(false);
  });
});

describe("aiProcessing consent", () => {
  it("is off by default, is turned on and off explicitly, and each real change is logged", async () => {
    expect((await getP("alice")).j.ai).toEqual({ aiProcessing: false });
    const on = await putP("alice", { revision: 0, ai: { aiProcessing: true } });
    expect(on.r.status).toBe(200);
    expect(on.j.ai).toEqual({ aiProcessing: true });
    expect(st.fs.data.get("users/alice/clubPrefs/main").ai.aiProcessing).toBe(true);
    await putP("alice", { revision: 1, ai: { aiProcessing: true } });
    const off = await putP("alice", { revision: 2, ai: { aiProcessing: false } });
    expect(off.j.ai).toEqual({ aiProcessing: false });
    const keys = [...st.fs.data.entries()].filter(([k]) => k.startsWith("users/alice/consents/")).map(([, v]) => `${v.key}=${v.value}`);
    expect(keys).toEqual(["ai.aiProcessing=true", "ai.aiProcessing=false"]);
  });
  it("does not touch the sharing toggles, and rejects unknown or non-boolean ai keys", async () => {
    await putP("alice", { revision: 0, sharing: { shareName: true } });
    await putP("alice", { revision: 1, ai: { aiProcessing: true } });
    expect((await getP("alice")).j.sharing).toMatchObject({ shareName: true });
    expect((await putP("alice", { revision: 2, ai: { other: true } })).r.status).toBe(400);
    expect((await putP("alice", { revision: 2, ai: { aiProcessing: "yes" } })).r.status).toBe(400);
  });
});

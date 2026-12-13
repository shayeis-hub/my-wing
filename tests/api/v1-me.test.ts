import { describe, it, expect, vi, beforeEach } from "vitest";

const st: { uid: string | null; user: any; prefs: any; sets: { path: string; d: any }[]; rate: boolean } = { uid: "alice", user: {}, prefs: null, sets: [], rate: true };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => st.rate }));
vi.mock("@/lib/firebase/admin", () => {
  const FieldValue = { serverTimestamp: () => "TS" };
  const ref = (path: string) => ({
    path,
    get: async () => {
      if (path.endsWith("clubPrefs/main")) return { exists: !!st.prefs, data: () => st.prefs };
      if (path.startsWith("users/")) return { exists: true, data: () => st.user };
      return { exists: false, data: () => undefined };
    },
  });
  const firestore: any = () => ({
    doc: ref,
    collection: (c: string) => ({ doc: () => ref(c + "/auto") }),
    runTransaction: async (fn: any) => fn({
      get: (r: any) => r.get(),
      set: (r: any, d: any) => { st.sets.push({ path: r.path, d }); if (r.path.endsWith("clubPrefs/main")) st.prefs = d; },
    }),
  });
  firestore.FieldValue = FieldValue;
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ emailVerified: true, email: "a@x.com" }) }) }, getAdminApp: () => {} };
});

const ORIGIN = "https://portal.example";
const mk = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://x/api/v1/me", { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
beforeEach(() => { Object.assign(st, { uid: "alice", user: { displayName: "A", role: "admin" }, prefs: null, sets: [], rate: true }); process.env.V1_ALLOWED_ORIGINS = ORIGIN; });

describe("AUTH-01 /api/v1/me", () => {
  it("401 without a verified token, in the uniform error shape", async () => {
    st.uid = null;
    const { GET } = await import("@/app/api/v1/me/route");
    const r = await GET(mk("GET"));
    expect(r.status).toBe(401);
    const b = await r.json();
    expect(Object.keys(b).sort()).toEqual(["code", "message", "requestId"]);
  });
  it("returns only the caller's own data; uid comes from the token, never the request", async () => {
    const { GET } = await import("@/app/api/v1/me/route");
    const r = await GET(mk("GET", undefined, { "x-uid": "mallory" }));
    const b = await r.json();
    expect(b.uid).toBe("alice");
    expect(b.entitlementsMode).toBe("shadow");
    expect(b.roles.admin).toBe(true);
    expect(JSON.stringify(b)).not.toMatch(/email/i);
  });
});

describe("AUTH-02 CORS is an exact allowlist", () => {
  it("allows the portal origin, never credentials, never a wildcard", async () => {
    const { GET, OPTIONS } = await import("@/app/api/v1/me/route");
    const ok = await GET(mk("GET", undefined, { origin: ORIGIN }));
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(ok.headers.get("access-control-allow-credentials")).toBeNull();
    const pre = await OPTIONS(mk("OPTIONS", undefined, { origin: ORIGIN }));
    expect(pre.status).toBe(204);
    // every method the API serves must be allowed, or the browser blocks the call after a successful preflight
    expect(pre.headers.get("access-control-allow-methods")).toBe("GET, PATCH, POST, PUT, DELETE, OPTIONS");
  });
  it("gives no CORS headers to other origins and refuses their preflight", async () => {
    const { GET, OPTIONS } = await import("@/app/api/v1/me/route");
    for (const o of ["https://evil.example", "https://portal.example.evil.com", "http://portal.example", "null"]) {
      expect((await GET(mk("GET", undefined, { origin: o }))).headers.get("access-control-allow-origin")).toBeNull();
      expect((await OPTIONS(mk("OPTIONS", undefined, { origin: o }))).status).toBe(403);
    }
  });
  it("no allowlist configured means nothing is allowed", async () => {
    process.env.V1_ALLOWED_ORIGINS = "";
    const { GET } = await import("@/app/api/v1/me/route");
    expect((await GET(mk("GET", undefined, { origin: ORIGIN }))).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("AUTH-03 /api/v1/me/preferences", () => {
  it("defaults share nothing", async () => {
    const { GET } = await import("@/app/api/v1/me/preferences/route");
    const b = await (await GET(mk("GET"))).json();
    expect(Object.values(b.sharing).every((v) => v === false)).toBe(true);
    expect(b.revision).toBe(0);
  });
  it("saves, bumps the revision and logs one consent entry per real change", async () => {
    const { PATCH } = await import("@/app/api/v1/me/preferences/route");
    const r = await PATCH(mk("PATCH", { revision: 0, sharing: { shareName: true, shareMeals: false } }));
    expect(r.status).toBe(200);
    expect((await r.json()).revision).toBe(1);
    const logs = st.sets.filter((s) => s.path.endsWith("/auto"));
    expect(logs).toHaveLength(1); // shareMeals false->false is not a change
    expect(logs[0].d).toMatchObject({ key: "sharing.shareName", value: true, policyVersion: 1 });
  });
  it("409 on a stale revision and nothing is written", async () => {
    st.prefs = { sharing: { shareName: true, shareMeals: false, shareWeight: false, shareProgress: false }, notifications: { community: true, reminders: true, digest: true }, revision: 3 };
    const { PATCH } = await import("@/app/api/v1/me/preferences/route");
    const r = await PATCH(mk("PATCH", { revision: 2, sharing: { shareName: false } }));
    expect(r.status).toBe(409);
    expect(st.sets).toHaveLength(0);
  });
  it("rejects unknown keys, wrong types, empty and non-object bodies", async () => {
    const { PATCH } = await import("@/app/api/v1/me/preferences/route");
    for (const body of [{ revision: 0, sharing: { shareEverything: true } }, { revision: 0, sharing: { shareName: "yes" } }, { revision: 0 }, { sharing: { shareName: true } }, { revision: 0, role: "admin" }, [], "x"]) {
      expect((await PATCH(mk("PATCH", body))).status).toBe(400);
    }
    expect(st.sets).toHaveLength(0);
  });
  it("429 when rate limited and 401 when anonymous", async () => {
    const { PATCH } = await import("@/app/api/v1/me/preferences/route");
    st.rate = false;
    expect((await PATCH(mk("PATCH", { revision: 0, sharing: { shareName: true } }))).status).toBe(429);
    st.uid = null;
    expect((await PATCH(mk("PATCH", {}))).status).toBe(401);
  });
});

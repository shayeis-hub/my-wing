import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "u1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({}) }, getAdminApp: () => {} };
});
let fetchFn: any;
const route = () => import("@/app/api/club/tracking-sync/route");
const rq = (method: string, body?: unknown) => new Request("http://x/api/club/tracking-sync", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }) as any;
const today = new Date().toISOString().slice(0, 10);

beforeEach(() => {
  process.env.CLUB_LINK_SECRET = "s".repeat(40); process.env.CLUB_LINK_ENABLED = "1"; process.env.CLUB_API_URL = "https://club.example"; process.env.CLUB_TRACKING_SYNC_ENABLED = "1"; delete process.env.VERCEL_ENV;
  st.fs = makeFs(); st.uid = "u1";
  st.fs.data.set("users/u1", { wingId: "w1", wingIds: ["w1"] });
  st.fs.data.set(`wings/w1/checkins/u1_${today}`, { waterGlasses: 0.3, steps: 4000, vegetablesServings: 2, notes: "private" });
  fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ linked: true, written: 2 }) })); vi.stubGlobal("fetch", fetchFn);
});

describe("POST /api/club/tracking-sync", () => {
  it("CTS-01 flag off: nothing happens", async () => {
    delete process.env.CLUB_TRACKING_SYNC_ENABLED;
    expect(await (await (await route()).POST(rq("POST"))).json()).toEqual({ enabled: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("CTS-02 no consent: nothing is sent", async () => {
    const j = await (await (await route()).POST(rq("POST"))).json();
    expect(j.synced).toBe(false); expect(fetchFn).not.toHaveBeenCalled();
  });
  it("CTS-03 consent: sends only water in ml, steps and vegetables, never notes", async () => {
    await (await route()).PUT(rq("PUT", { consent: true }));
    const j = await (await (await route()).POST(rq("POST"))).json();
    expect(j.synced).toBe(true);
    const body = JSON.parse(fetchFn.mock.calls[0][1].body);
    expect(body.appUid).toBe("u1"); expect(body.days).toEqual([{ date: today, waterMl: 300, steps: 4000, vegetablesServings: 2 }]);
    expect(JSON.stringify(body)).not.toContain("private");
  });
  it("CTS-04 consent revoked: sending stops", async () => {
    await (await route()).PUT(rq("PUT", { consent: true }));
    await (await route()).PUT(rq("PUT", { consent: false }));
    await (await route()).POST(rq("POST"));
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("CTS-05 signed-out is 401", async () => {
    st.uid = null; expect((await (await route()).POST(rq("POST"))).status).toBe(401);
  });
});

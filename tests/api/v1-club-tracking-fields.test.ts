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
const req = (method: string, url: string, body?: unknown) => new Request("http://x" + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const checkins = () => import("@/app/api/v1/me/checkins/route");
const activity = () => import("@/app/api/v1/me/activity/route");
beforeEach(() => { st.fs = makeFs(); st.uid = "alice"; });

describe("club tracking fields (water in ml, meals count, focus)", () => {
  it("TRK-01 stores waterMl, mealsCount and focus and reads them back", async () => {
    const { POST, GET } = await checkins();
    const a = await POST(req("POST", "/c", { localDate: "2027-03-01", waterMl: 1600, vegetablesServings: 2, mealsCount: 3, focus: true }));
    expect(a.status).toBe(201);
    const items = (await (await GET(req("GET", "/c"))).json()).items;
    expect(items[0]).toMatchObject({ localDate: "2027-03-01", waterMl: 1600, vegetablesServings: 2, mealsCount: 3, focus: true, revision: 1 });
  });
  it("TRK-02 rejects out-of-range or wrong-typed values", async () => {
    const { POST } = await checkins();
    for (const bad of [{ waterMl: -1 }, { waterMl: 10001 }, { waterMl: 1.5 }, { mealsCount: 31 }, { focus: "yes" }])
      expect((await POST(req("POST", "/c", { localDate: "2027-03-01", ...bad }))).status).toBe(400);
  });
  it("TRK-03 updating one day needs the current revision and keeps the other fields", async () => {
    const { POST, GET } = await checkins();
    await POST(req("POST", "/c", { localDate: "2027-03-01", waterMl: 600, mealsCount: 1 }));
    expect((await POST(req("POST", "/c", { localDate: "2027-03-01", waterMl: 800 }))).status).toBe(409);
    expect((await POST(req("POST", "/c", { localDate: "2027-03-01", waterMl: 800, revision: 1 }))).status).toBe(200);
    expect((await (await GET(req("GET", "/c"))).json()).items[0]).toMatchObject({ waterMl: 800, mealsCount: 1, revision: 2 });
  });
  it("TRK-04 club steps never beat a sensor or health source and never add up", async () => {
    const { POST, GET } = await activity();
    await POST(req("POST", "/a", { localDate: "2027-03-01", source: "club", steps: 9000 }));
    let b = await (await GET(req("GET", "/a"))).json();
    expect(b.items[0].effective).toEqual({ steps: 9000, source: "club" });
    await POST(req("POST", "/a", { localDate: "2027-03-01", source: "manual", steps: 7000 }));
    await POST(req("POST", "/a", { localDate: "2027-03-01", source: "healthkit", steps: 8200 }));
    b = await (await GET(req("GET", "/a"))).json();
    expect(b.items[0].effective).toEqual({ steps: 8200, source: "healthkit" });
    expect(b.items[0].bySource).toEqual({ club: 9000, manual: 7000, healthkit: 8200 });
  });
  it("TRK-05 one member never sees another member's club tracking", async () => {
    const { POST, GET } = await checkins();
    await POST(req("POST", "/c", { localDate: "2027-03-01", waterMl: 900 }));
    st.uid = "bob";
    expect((await (await GET(req("GET", "/c"))).json()).items).toHaveLength(0);
  });
});

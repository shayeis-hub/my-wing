import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { dayFromAppCheckin, litersToMl, parseSyncDays, planCheckinWrite } from "@/lib/server/v1/trackingSync";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "app1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({}) }, getAdminApp: () => {} };
});
const SECRET = "s".repeat(40);
const req = (method: string, body?: unknown, h: Record<string, string> = {}) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json", ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const syncR = () => import("@/app/api/v1/internal/club-link/sync/route");
const post = async (body: unknown, secret: string | null = SECRET) => { const r = await (await syncR()).POST(req("POST", body, secret ? { "x-club-link-secret": secret } : {})); return { r, j: await r.json() }; };

beforeEach(() => {
  process.env.CLUB_LINK_SECRET = SECRET; st.fs = makeFs();
  st.fs.data.set("clubWingSeats/clubU", { appUid: "appuid1", wingId: "w1", status: "מחובר", emailLower: "a@b.c" });
});

describe("tracking sync pure helpers", () => {
  it("TS-01 liters to ml, rounded to 10 and bounded", () => {
    expect(litersToMl(0.3)).toBe(300); expect(litersToMl(1.25)).toBe(1250); expect(litersToMl(0)).toBeNull(); expect(litersToMl(11)).toBeNull(); expect(litersToMl("2")).toBeNull();
  });
  it("TS-02 app check-in becomes a sync day; empty or invalid gives null", () => {
    expect(dayFromAppCheckin("2026-12-01", { waterGlasses: 0.3, steps: 5000, vegetablesServings: 2 })).toEqual({ date: "2026-12-01", waterMl: 300, steps: 5000, vegetablesServings: 2 });
    expect(dayFromAppCheckin("2026-12-01", { waterGlasses: 0, steps: 0 })).toBeNull();
    expect(dayFromAppCheckin("bad", { steps: 10 })).toBeNull();
  });
  it("TS-03 parseSyncDays rejects unknown fields, bad dates, duplicates, out-of-range", () => {
    expect(parseSyncDays([{ date: "2026-12-01", waterMl: 300 }])).toHaveLength(1);
    expect(parseSyncDays([{ date: "2026-12-01", weightKg: 80 }])).toBeNull();
    expect(parseSyncDays([{ date: "2026-12-01" }, { date: "2026-12-01" }])).toBeNull();
    expect(parseSyncDays([{ date: "2026-12-01", waterMl: 99999 }])).toBeNull();
    expect(parseSyncDays(Array.from({ length: 41 }, (_, i) => ({ date: `2026-11-${String((i % 28) + 1).padStart(2, "0")}` })))).toBeNull();
  });
  it("TS-04 planCheckinWrite writes only changed app values", () => {
    expect(planCheckinWrite(undefined, { date: "d", waterMl: 300 })).toEqual({ fields: { waterMl: 300 }, synced: { waterMl: 300 } });
    expect(planCheckinWrite({ syncedFromApp: { waterMl: 300 }, waterMl: 600 }, { date: "d", waterMl: 300 })).toBeNull();
    expect(planCheckinWrite({ syncedFromApp: { waterMl: 300 } }, { date: "d", waterMl: 400 })?.fields).toEqual({ waterMl: 400 });
  });
});

describe("POST /internal/club-link/sync", () => {
  it("TS-05 needs the shared secret", async () => {
    expect((await post({ appUid: "appuid1", days: [] }, null)).r.status).toBe(401);
    expect((await post({ appUid: "appuid1", days: [] }, "x".repeat(40))).r.status).toBe(401);
  });
  it("TS-06 unlinked app uid writes nothing", async () => {
    const { j } = await post({ appUid: "stranger1", days: [{ date: "2026-12-01", waterMl: 300 }] });
    expect(j.linked).toBe(false);
    expect([...st.fs.data.keys()].some((k) => k.includes("trackCheckins"))).toBe(false);
  });
  it("TS-07 writes water and club-source steps to the seat owner, empty list reports linked", async () => {
    expect((await post({ appUid: "appuid1", days: [] })).j.linked).toBe(true);
    const { j } = await post({ appUid: "appuid1", days: [{ date: "2026-12-01", waterMl: 300, steps: 4000 }] });
    expect(j.linked).toBe(true); expect(j.written).toBe(2);
    const c: any = st.fs.data.get("users/clubU/trackCheckins/2026-12-01"); expect(c.waterMl).toBe(300); expect(c.revision).toBe(1);
    const a: any = st.fs.data.get("users/clubU/trackActivity/2026-12-01_club"); expect(a.steps).toBe(4000); expect(a.source).toBe("club");
  });
  it("TS-08 same values again write nothing; a club edit survives until the app value changes", async () => {
    const day = { date: "2026-12-01", waterMl: 300, steps: 4000 };
    await post({ appUid: "appuid1", days: [day] });
    expect((await post({ appUid: "appuid1", days: [day] })).j.written).toBe(0);
    st.fs.data.set("users/clubU/trackCheckins/2026-12-01", { ...(st.fs.data.get("users/clubU/trackCheckins/2026-12-01") as any), waterMl: 1000 });
    await post({ appUid: "appuid1", days: [day] });
    expect((st.fs.data.get("users/clubU/trackCheckins/2026-12-01") as any).waterMl).toBe(1000);
    await post({ appUid: "appuid1", days: [{ ...day, waterMl: 500 }] });
    expect((st.fs.data.get("users/clubU/trackCheckins/2026-12-01") as any).waterMl).toBe(500);
  });
  it("TS-09 malformed body is a 400", async () => {
    expect((await post({ appUid: "appuid1", days: [{ date: "2026-12-01", waterMl: 99999 }] })).r.status).toBe(400);
    expect((await post({ appUid: "!", days: [] })).r.status).toBe(400);
  });
});

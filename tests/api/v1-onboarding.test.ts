import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "admin1", fs: makeFs() };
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
const onb = () => import("@/app/api/v1/me/onboarding/route");
const aOnb = () => import("@/app/api/v1/admin/onboarding/route");
const grants = () => import("@/app/api/v1/admin/grants/route");

async function get(uid: string) { as(uid); const r = await (await onb()).GET(req("GET")); return { r, j: await r.json() }; }
async function put(uid: string, body: any) { as(uid); const r = await (await onb()).PUT(req("PUT", body)); return { r, j: await r.json() }; }
const member = async (uid: string) => { as("admin1"); await (await grants()).POST(req("POST", { uid, type: "membership", active: true })); };
const seedContent = (id: string, o: any = {}) => st.fs.data.set(`contentPublished/${id}`, { title: id, kind: "מאמר", topic: "הרגלים", access: "חברים", summary: "s", ...o });

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  as("admin1");
});

describe("access", () => {
  it("401 without token; a non-member gets a locked journey and cannot write; admin route is admin only", async () => {
    as(null);
    expect((await (await onb()).GET(req("GET"))).status).toBe(401);
    expect((await (await onb()).PUT(req("PUT", { complete: true }))).status).toBe(401);
    const g = await get("cara");
    expect(g.j).toMatchObject({ entitled: false, status: "locked" });
    expect(JSON.stringify(g.j)).not.toContain("steps");
    expect((await put("cara", { step: "basics", values: { age: 30 } })).r.status).toBe(403);
    expect(st.fs.data.has("users/cara/clubProfile/main")).toBe(false);
    as(null); expect((await (await aOnb()).GET(req("GET"))).status).toBe(401);
    as("alice"); expect((await (await aOnb()).GET(req("GET"))).status).toBe(403);
  });
});

describe("journey and persistence", () => {
  it("starts empty, saves steps independently, persists across reads, and can be revisited and updated", async () => {
    await member("alice");
    const a = await get("alice");
    expect(a.j).toMatchObject({ entitled: true, status: "not_started", doneCount: 0, total: 6, nextStep: "basics" });
    const s1 = await put("alice", { step: "basics", values: { age: 34, gender: "אישה" } });
    expect(s1.j).toMatchObject({ status: "in_progress", doneCount: 1, nextStep: "goals" });
    expect(s1.j.profile).toMatchObject({ age: 34, gender: "אישה" });
    await put("alice", { step: "region", values: { region: "שרון", groupPreference: "קבוצה קטנה" } });   // out of order is fine
    const again = await get("alice");
    expect(again.j.steps.map((s: any) => s.done)).toEqual([true, false, false, false, true, false]);
    expect(again.j.nextStep).toBe("goals");                                                           // first step that was not completed
    expect(again.j.profile).toMatchObject({ age: 34, region: "שרון" });
    const upd = await put("alice", { step: "basics", values: { age: 35 } });                           // update later
    expect(upd.j.profile.age).toBe(35); expect(upd.j.profile.gender).toBe("אישה"); expect(upd.j.doneCount).toBe(2);
    const clear = await put("alice", { step: "basics", values: { age: null, gender: "" } });
    expect(clear.j.profile.age).toBeNull();
  });
  it("validates per step and rejects fields that belong to another step", async () => {
    await member("alice");
    for (const bad of [
      { step: "basics", values: { age: 17 } }, { step: "basics", values: { age: 121 } }, { step: "basics", values: { age: 3.5 } }, { step: "basics", values: { gender: "x" } },
      { step: "basics", values: { goal: "מטרה" } }, { step: "goals", values: { goal: "א".repeat(301) } }, { step: "region", values: { region: "א".repeat(81) } },
      { step: "nope" }, { step: "basics", values: { weight: 80 } }, { step: "basics", values: [] }, {}, { step: "basics", complete: true },
    ]) expect((await put("alice", bad)).r.status, JSON.stringify(bad)).toBe(400);
    expect((await put("alice", { step: "sharing" })).r.status).toBe(200);                              // a step without fields
  });
  it("finishing is allowed with missing steps and never blocks anything; all six steps also complete it", async () => {
    await member("alice"); await member("bob");
    await put("alice", { step: "goals", values: { goal: "לישון טוב יותר" } });
    const done = await put("alice", { complete: true });
    expect(done.j).toMatchObject({ status: "completed", doneCount: 1 });
    expect(done.j.completedAt).toBeTruthy();
    const first = done.j.completedAt;
    expect((await put("alice", { complete: true })).j.completedAt).toBe(first);                       // idempotent
    expect((await put("alice", { step: "basics", values: { age: 40 } })).j.status).toBe("completed");   // can still edit afterwards
    for (const s of ["basics", "goals", "routine", "support", "region", "sharing"]) await put("bob", { step: s });
    expect((await get("bob")).j.status).toBe("completed");
  });
});

describe("first practical step", () => {
  it("suggests content matching the goal, then the next session and an open challenge; respects entitlement", async () => {
    await member("alice");
    seedContent("c-sleep", { topic: "שינה", kind: "מדריך", title: "מדריך שינה" });
    seedContent("c-hab", { topic: "הרגלים", kind: "מאמר", title: "מאמר הרגלים" });
    seedContent("c-paid", { topic: "שינה", kind: "מדריך", title: "בתשלום", access: "רכישה נפרדת" });
    const DAY = 86400000, jd = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(ms);
    st.fs.data.set("clubSessions/s1", { status: "פורסם", title: "מפגש", access: "חברים", date: jd(Date.now() + 2 * DAY), time: "20:00", durationMin: 60, attendeeIds: [] });
    st.fs.data.set("clubSessions/s2", { status: "פורסם", title: "סגור למנויים אחרים", access: "רכישה נפרדת", date: jd(Date.now() + 1 * DAY), time: "20:00", durationMin: 60, attendeeIds: [] });
    st.fs.data.set("clubChallenges/ch1", { status: "פורסם", title: "אתגר", access: "חברים", dailyAction: "לשתות מים", startDate: jd(Date.now() - DAY), endDate: jd(Date.now() + 5 * DAY) });
    const none = await get("alice");
    expect(none.j.suggestions.map((s: any) => s.kind)).toEqual(["content", "session", "challenge"]);
    expect(none.j.suggestions[0].id).toBe("c-sleep");                                                   // no goal yet: kind order only (guide before article), paid item excluded
    await put("alice", { step: "goals", values: { goal: "אני רוצה לישון טוב יותר" } });
    const g = await get("alice");
    expect(g.j.suggestions[0]).toMatchObject({ kind: "content", id: "c-sleep", screen: "content" });
    expect(g.j.suggestions[1]).toMatchObject({ id: "s1", screen: "events" });                           // s2 is not entitled
    expect(g.j.suggestions[2]).toMatchObject({ id: "ch1", screen: "challenges" });
  });
});

describe("privacy", () => {
  it("profile values are visible only to their owner; admin sees status only; other members see nothing", async () => {
    await member("alice"); await member("bob");
    await put("alice", { step: "basics", values: { age: 41, gender: "אישה" } });
    await put("alice", { step: "region", values: { region: "חיפה" } });
    await put("alice", { step: "goals", values: { goal: "סוד אישי" } });
    const bob = await get("bob");
    expect(JSON.stringify(bob.j)).not.toMatch(/חיפה|סוד אישי|alice/);
    expect(bob.j.profile.age).toBeNull();
    as("admin1");
    const a = await (await (await aOnb()).GET(req("GET"))).json();
    expect(a.items).toHaveLength(1);
    expect(a.items[0]).toMatchObject({ uid: "alice", displayName: "alice", status: "in_progress", doneCount: 3 });
    expect(JSON.stringify(a)).not.toMatch(/חיפה|סוד אישי|אישה|"age":|"goal":|"region":|"gender":|"values":/);
    // the mirror document holds no profile values at all
    expect(Object.keys(st.fs.data.get("clubOnboarding/alice")).sort()).toEqual(["completedAt", "displayName", "doneCount", "parts", "startedAt", "updatedAt"]);
  });
  it("never reads Wingpact tracking data", async () => {
    await member("alice");
    const reads: string[] = [];
    const orig = st.fs.firestore;
    st.fs.firestore = () => { const f: any = orig(); const doc = f.doc.bind(f); f.doc = (p: string) => { reads.push(p); return doc(p); }; const col = f.collection.bind(f); f.collection = (p: string) => { reads.push(p); return col(p); }; return f; };
    await put("alice", { step: "basics", values: { age: 30 } }); await get("alice");
    st.fs.firestore = orig;
    expect(reads.filter((p) => /weight|mood|notes|meals|tracking|wing|checkins/i.test(p))).toEqual([]);
  });
});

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
const ctx = (o: Record<string, string>) => ({ params: Promise.resolve(o) }) as any;

const aList = () => import("@/app/api/v1/admin/challenges/route");
const aOne = () => import("@/app/api/v1/admin/challenges/[id]/route");
const aStatus = () => import("@/app/api/v1/admin/challenges/[id]/status/route");
const mList = () => import("@/app/api/v1/challenges/route");
const mOne = () => import("@/app/api/v1/challenges/[id]/route");
const mPart = () => import("@/app/api/v1/challenges/[id]/participation/route");
const mChk = () => import("@/app/api/v1/challenges/[id]/checkins/route");
const grants = () => import("@/app/api/v1/admin/grants/route");

const jd = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(ms);
const DAY = 86400000;
const today = () => jd(Date.now());
const ch = (o: any = {}) => ({ title: "שבוע של מים", description: "כוס מים לפני כל ארוחה", startDate: jd(Date.now() - 2 * DAY), endDate: jd(Date.now() + 5 * DAY), dailyAction: "לשתות כוס מים לפני הארוחה", targetDays: 5, access: "חברים", price: 0, ...o });

async function create(body: any) { as("admin1"); const r = await (await aList()).POST(req("POST", body)); return { r, j: await r.json() }; }
async function setStatus(id: string, action: string, revision: number) { as("admin1"); const r = await (await aStatus()).POST(req("POST", { action, revision }), ctx({ id })); return { r, j: await r.json() }; }
async function pub(body: any) { const c = await create(body); const p = await setStatus(c.j.id, "publish", c.j.revision); return { id: c.j.id as string, rev: p.j.revision as number }; }
const grantMember = async (uid: string) => { as("admin1"); return (await grants()).POST(req("POST", { uid, type: "membership", active: true })); };
async function join(uid: string, id: string, joined: boolean) { as(uid); const r = await (await mPart()).PUT(req("PUT", { joined }), ctx({ id })); return { r, j: await r.json() }; }
async function mark(uid: string, id: string, done: boolean, date?: string) { as(uid); const r = await (await mChk()).PUT(req("PUT", { done, ...(date ? { date } : {}) }), ctx({ id })); return { r, j: await r.json() }; }
async function list(uid: string) { as(uid); const r = await (await mList()).GET(req("GET")); return { r, j: await r.json() }; }

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  as("admin1");
});

describe("admin only", () => {
  it("401 without token and 403 for a normal user on every admin challenge route", async () => {
    for (const who of [null, "alice"]) {
      as(who);
      const want = who ? 403 : 401;
      expect((await (await aList()).GET(req("GET"))).status).toBe(want);
      expect((await (await aList()).POST(req("POST", ch()))).status).toBe(want);
      expect((await (await aOne()).GET(req("GET"), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aOne()).PUT(req("PUT", {}), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aStatus()).POST(req("POST", {}), ctx({ id: "x" }))).status).toBe(want);
    }
  });
  it("member routes need sign-in", async () => {
    as(null);
    expect((await (await mList()).GET(req("GET"))).status).toBe(401);
    expect((await (await mPart()).PUT(req("PUT", { joined: true }), ctx({ id: "x" }))).status).toBe(401);
    expect((await (await mChk()).PUT(req("PUT", { done: true }), ctx({ id: "x" }))).status).toBe(401);
  });
});

describe("validation", () => {
  it("rejects bad input", async () => {
    for (const bad of [{ title: "" }, { dailyAction: "" }, { startDate: "2026-02-30" }, { endDate: "2000-01-01" }, { targetDays: 0 }, { targetDays: 99 }, { access: "x" }, { access: "רכישה נפרדת", price: 0 }]) {
      expect((await create(ch(bad))).r.status, JSON.stringify(bad)).toBe(400);
    }
  });
  it("defaults targetDays to the full length and needs a description to publish", async () => {
    const c = await create(ch({ targetDays: undefined, startDate: "2026-12-01", endDate: "2026-12-10" }));
    expect(c.r.status).toBe(201); expect(c.j.targetDays).toBe(10); expect(c.j.status).toBe("טיוטה");
    const d = await create(ch({ description: "" }));
    expect((await setStatus(d.j.id, "publish", d.j.revision)).r.status).toBe(422);
  });
});

describe("lifecycle: publish, close, archive", () => {
  it("drafts are invisible to members; publish shows; close stops joining but joiners keep seeing it; archive is final", async () => {
    const c = await create(ch());
    await grantMember("alice");
    expect((await list("alice")).j.items).toHaveLength(0);
    expect((await (await mOne()).GET(req("GET"), ctx({ id: c.j.id }))).status).toBe(404);
    expect((await join("alice", c.j.id, true)).r.status).toBe(404);
    let p = await setStatus(c.j.id, "publish", c.j.revision);
    expect(p.j.status).toBe("פורסם");
    expect((await join("alice", c.j.id, true)).r.status).toBe(200);
    await grantMember("bob");
    let cl = await setStatus(c.j.id, "close", p.j.revision);
    expect(cl.j.status).toBe("סגור");
    expect((await join("bob", c.j.id, true)).r.status).toBe(409);
    expect((await list("bob")).j.items).toHaveLength(0);              // closed and not joined: hidden
    const a = (await list("alice")).j.items[0];                         // closed but joined: still visible
    expect(a.joined).toBe(true); expect(a.canCheckin).toBe(false);
    expect((await mark("alice", c.j.id, true)).r.status).toBe(409);
    expect((await setStatus(c.j.id, "unpublish", cl.j.revision)).r.status).toBe(409);
    const ar = await setStatus(c.j.id, "archive", cl.j.revision);
    expect(ar.j.status).toBe("ארכיון");
    expect((await list("alice")).j.items[0].open).toBe(false);
    expect((await setStatus(c.j.id, "reopen", ar.j.revision)).r.status).toBe(409);
    expect((await (await aOne()).PUT(req("PUT", { ...ch(), revision: ar.j.revision }), ctx({ id: c.j.id }))).status).toBe(409);
  });
  it("unpublish only while nobody joined; reopen after close", async () => {
    const { id, rev } = await pub(ch());
    await grantMember("alice");
    await join("alice", id, true);
    expect((await setStatus(id, "unpublish", rev)).r.status).toBe(409);
    const cl = await setStatus(id, "close", rev);
    const ro = await setStatus(id, "reopen", cl.j.revision);
    expect(ro.j.status).toBe("פורסם");
    const e = await pub(ch());
    expect((await setStatus(e.id, "unpublish", e.rev)).j.status).toBe("טיוטה");
  });
  it("stale revision is a 409; schedule and daily action lock after members joined", async () => {
    const { id, rev } = await pub(ch());
    as("admin1");
    expect((await (await aStatus()).POST(req("POST", { action: "close", revision: rev - 1 }), ctx({ id }))).status).toBe(409);
    await grantMember("alice"); await join("alice", id, true);
    const put = async (o: any) => { as("admin1"); return (await (await aOne()).PUT(req("PUT", { ...ch(), ...o, revision: rev }), ctx({ id }))); };
    const r1 = await put({ dailyAction: "אחר" }); expect(r1.status).toBe(422);
    expect((await put({ targetDays: 3 })).status).toBe(422);
    const ok = await put({ title: "כותרת חדשה", description: "חדש" }); expect(ok.status).toBe(200);
    expect((await ok.json()).title).toBe("כותרת חדשה");
  });
});

describe("entitlement is enforced on the server", () => {
  it("a non-member cannot join or check in; a member can; free is open to any signed-in user; paid needs a purchase grant", async () => {
    const m = await pub(ch());
    expect((await join("cara", m.id, true)).r.status).toBe(403);
    expect((await mark("cara", m.id, true)).r.status).toBe(403);
    const view = (await list("cara")).j.items[0];
    expect(view.entitled).toBe(false); expect(view.canJoin).toBe(false);
    await grantMember("alice");
    expect((await join("alice", m.id, true)).r.status).toBe(200);
    const f = await pub(ch({ access: "חינם" }));
    expect((await join("cara", f.id, true)).r.status).toBe(200);
    const paid = await pub(ch({ access: "רכישה נפרדת", price: 49 }));
    expect((await join("alice", paid.id, true)).r.status).toBe(403);
    as("admin1");
    expect((await (await grants()).POST(req("POST", { uid: "alice", type: "purchase", contentId: paid.id, active: true }))).status).toBeLessThan(300);
    expect((await join("alice", paid.id, true)).r.status).toBe(200);
  });
  it("losing membership stops check-ins but keeps the member's own history readable", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await join("alice", id, true); await mark("alice", id, true);
    as("admin1"); await (await grants()).POST(req("POST", { uid: "alice", type: "membership", active: false }));
    expect((await mark("alice", id, true, jd(Date.now() - DAY))).r.status).toBe(403);
    const v = (await list("alice")).j.items[0];
    expect(v.progress.doneDays).toBe(1); expect(v.canCheckin).toBe(false);
  });
});

describe("join, leave and consent", () => {
  it("join is idempotent, counted once, leave deletes the member's progress", async () => {
    const { id } = await pub(ch());
    await grantMember("alice");
    for (let i = 0; i < 3; i++) expect((await join("alice", id, true)).r.status).toBe(200);
    as("admin1");
    expect((await (await aOne()).GET(req("GET"), ctx({ id }))).status).toBe(200);
    const adm = await (await (await aOne()).GET(req("GET"), ctx({ id }))).json();
    expect(adm.joinedCount).toBe(1);
    await mark("alice", id, true);
    const left = await join("alice", id, false);
    expect(left.j.joined).toBe(false); expect(left.j.progress).toBeNull();
    expect(st.fs.data.has(`users/alice/challengeParticipation/${id}`)).toBe(false);
    expect((await join("alice", id, false)).r.status).toBe(200);          // leaving twice is fine
    as("admin1");
    expect((await (await (await aOne()).GET(req("GET"), ctx({ id }))).json()).joinedCount).toBe(0);
    await join("alice", id, true);
    expect((await list("alice")).j.items[0].progress.doneDays).toBe(0);     // rejoining starts from zero
  });
  it("cannot join an ended challenge", async () => {
    const { id } = await pub(ch({ startDate: jd(Date.now() - 9 * DAY), endDate: jd(Date.now() - 3 * DAY), targetDays: 3 }));
    await grantMember("alice");
    expect((await join("alice", id, true)).r.status).toBe(409);
  });
});

describe("daily check-in", () => {
  it("marks today once, a second mark is 409, undo works, progress and streak are computed on the server", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await join("alice", id, true);
    const a = await mark("alice", id, true);
    expect(a.r.status).toBe(200); expect(a.j.progress.todayDone).toBe(true); expect(a.j.progress.doneDays).toBe(1); expect(a.j.progress.streak).toBe(1);
    const dup = await mark("alice", id, true);
    expect(dup.r.status).toBe(409); expect(dup.j.error?.code ?? dup.j.code).toBe("already_checked_in");
    const y = await mark("alice", id, true, jd(Date.now() - DAY));
    expect(y.j.progress.doneDays).toBe(2); expect(y.j.progress.streak).toBe(2);
    const undo = await mark("alice", id, false);
    expect(undo.j.progress.todayDone).toBe(false); expect(undo.j.progress.doneDays).toBe(1);
    expect((await mark("alice", id, false)).r.status).toBe(200);           // undo of an unmarked day is a no-op
  });
  it("rejects future dates, dates older than yesterday, bad dates, days outside the challenge, and not-yet-started challenges", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await join("alice", id, true);
    expect((await mark("alice", id, true, jd(Date.now() + DAY))).r.status).toBe(422);
    expect((await mark("alice", id, true, jd(Date.now() - 2 * DAY))).r.status).toBe(422);
    expect((await mark("alice", id, true, "nonsense")).r.status).toBe(400);
    const up = await pub(ch({ startDate: jd(Date.now() + 2 * DAY), endDate: jd(Date.now() + 9 * DAY), targetDays: 4 }));
    expect((await join("alice", up.id, true)).r.status).toBe(200);          // may join before it starts
    expect((await mark("alice", up.id, true)).r.status).toBe(409);
    const edge = await pub(ch({ startDate: today(), endDate: jd(Date.now() + 4 * DAY), targetDays: 3 }));
    await join("alice", edge.id, true);
    expect((await mark("alice", edge.id, true, jd(Date.now() - DAY))).r.status).toBe(409);   // yesterday is before the start
  });
  it("needs a joined member, and completion flips at the target", async () => {
    const { id } = await pub(ch({ targetDays: 2 }));
    await grantMember("alice");
    expect((await mark("alice", id, true)).r.status).toBe(403);
    await join("alice", id, true);
    await mark("alice", id, true);
    const done = await mark("alice", id, true, jd(Date.now() - DAY));
    expect(done.j.progress.completed).toBe(true);
  });
});

describe("privacy", () => {
  it("members see only their own progress; no other member's data, no counts, no ranking fields", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await grantMember("bob");
    await join("alice", id, true); await mark("alice", id, true);
    await join("bob", id, true);
    const bob = await list("bob");
    const txt = JSON.stringify(bob.j);
    expect(bob.j.items[0].progress.doneDays).toBe(0);
    expect(txt).not.toContain("alice");
    expect(txt).not.toMatch(/joinedCount|leaderboard|rank|attendee|participants/i);
    const one = await (await (await mOne()).GET(req("GET"), ctx({ id }))).json();
    expect(JSON.stringify(one)).not.toMatch(/joinedCount|alice/);
    const noJoin = await list("cara");
    expect(noJoin.j.items[0].progress).toBeNull();
  });
  it("admin sees only the aggregate count, never who joined", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await join("alice", id, true); await mark("alice", id, true);
    as("admin1");
    const j = await (await (await aList()).GET(req("GET"))).json();
    expect(j.items[0].joinedCount).toBe(1);
    expect(JSON.stringify(j)).not.toMatch(/alice|checkins/);
  });
  it("never reads Wingpact tracking data", async () => {
    const { id } = await pub(ch());
    await grantMember("alice"); await join("alice", id, true); await mark("alice", id, true);
    const reads: string[] = [];
    const orig = st.fs.firestore;
    st.fs.firestore = () => { const f: any = orig(); const doc = f.doc.bind(f); f.doc = (p: string) => { reads.push(p); return doc(p); }; return f; };
    await list("alice"); await mark("alice", id, false);
    st.fs.firestore = orig;
    expect(reads.filter((p) => /weight|mood|notes|meals|tracking|wing/i.test(p))).toEqual([]);
  });
});

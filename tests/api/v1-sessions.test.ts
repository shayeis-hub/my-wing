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

const aList = () => import("@/app/api/v1/admin/sessions/route");
const aOne = () => import("@/app/api/v1/admin/sessions/[id]/route");
const aStatus = () => import("@/app/api/v1/admin/sessions/[id]/status/route");
const aRec = () => import("@/app/api/v1/admin/sessions/[id]/recording/route");
const mList = () => import("@/app/api/v1/sessions/route");
const mOne = () => import("@/app/api/v1/sessions/[id]/route");
const mReg = () => import("@/app/api/v1/sessions/[id]/registration/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const contentList = () => import("@/app/api/v1/content/route");
const contentOne = () => import("@/app/api/v1/content/[id]/route");

const jd = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(ms);
const DAY = 86400000;
const sess = (o: any = {}) => ({ title: "מפגש חודשי", activity: "מפגש קהילתי", description: "על התמדה", date: jd(Date.now() + 3 * DAY), time: "20:30", durationMin: 60, hostKind: "מנחה", hostName: "שי", joinUrl: "https://meet.example.com/abc", capacity: null, access: "חברים", price: 0, ...o });
const past = (o: any = {}) => sess({ date: jd(Date.now() - 3 * DAY), ...o });

async function create(body: any) { as("admin1"); const r = await (await aList()).POST(req("POST", body)); return { r, j: await r.json() }; }
async function setStatus(id: string, action: string, revision: number) { as("admin1"); const r = await (await aStatus()).POST(req("POST", { action, revision }), ctx({ id })); return { r, j: await r.json() }; }
async function pub(body: any) { const c = await create(body); const p = await setStatus(c.j.id, "publish", c.j.revision); return { id: c.j.id as string, rev: p.j.revision as number, r: p.r }; }
const grantMember = async (uid: string, active = true) => { as("admin1"); return (await grants()).POST(req("POST", { uid, type: "membership", active })); };
async function reg(uid: string, id: string, registered: boolean) { as(uid); const r = await (await mReg()).PUT(req("PUT", { registered }), ctx({ id })); return { r, j: await r.json() }; }
async function board(uid: string) { as(uid); const r = await (await mList()).GET(req("GET")); return { r, j: await r.json() }; }

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: "מנהל" } : { displayName: u });
  as("admin1");
});

describe("admin only", () => {
  it("401 without token and 403 for a normal user on all admin session routes", async () => {
    for (const who of [null, "alice"]) {
      as(who);
      const want = who ? 403 : 401;
      expect((await (await aList()).GET(req("GET"))).status).toBe(want);
      expect((await (await aList()).POST(req("POST", sess()))).status).toBe(want);
      expect((await (await aOne()).GET(req("GET"), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aStatus()).POST(req("POST", {}), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aRec()).POST(req("POST", {}), ctx({ id: "x" }))).status).toBe(want);
    }
  });
});

describe("validation and Asia/Jerusalem time", () => {
  it("rejects bad input", async () => {
    for (const bad of [{ title: "" }, { date: "2026-02-30" }, { time: "25:00" }, { durationMin: 2 }, { capacity: 0 }, { capacity: 1.5 }, { joinUrl: "http://insecure.example.com" }, { joinUrl: "javascript:alert(1)" }, { access: "פתוח" }, { hostKind: "x" }, { access: "רכישה נפרדת", price: 0 }]) {
      expect((await create(sess(bad))).r.status, JSON.stringify(bad)).toBe(400);
    }
  });
  it("stores startsAt in UTC for winter and summer time, and refuses a time that does not exist (DST gap)", async () => {
    const win = (await create(sess({ date: "2026-12-20", time: "20:30" }))).j.id;
    const sum = (await create(sess({ date: "2026-07-01", time: "20:30" }))).j.id;
    as("admin1");
    for (const [id, utc] of [[win, "2026-12-20T18:30:00.000Z"], [sum, "2026-07-01T17:30:00.000Z"]] as const) {
      await (await aStatus()).POST(req("POST", { action: "publish", revision: 1 }), ctx({ id }));
      as("alice"); const g = await (await mOne()).GET(req("GET"), ctx({ id })); const j = await g.json();
      expect(j.startsAt).toBe(utc); expect(j.tz).toBe("Asia/Jerusalem"); as("admin1");
    }
    expect((await create(sess({ date: "2026-03-27", time: "02:30" }))).r.status).toBe(400);
  });
});

describe("visibility and lifecycle", () => {
  it("drafts are invisible to members; publish needs a description; unknown ids are 404", async () => {
    const c = await create(sess());
    expect((await board("alice")).j.items).toHaveLength(0);
    as("alice"); expect((await (await mOne()).GET(req("GET"), ctx({ id: c.j.id }))).status).toBe(404);
    expect((await reg("alice", c.j.id, true)).r.status).toBe(404);
    const d = await create(sess({ description: "" }));
    expect((await setStatus(d.j.id, "publish", d.j.revision)).r.status).toBe(422);
    expect((await setStatus(c.j.id, "publish", 99)).r.status).toBe(409);
    expect((await setStatus(c.j.id, "publish", c.j.revision)).r.status).toBe(200);
    expect((await board("alice")).j.items).toHaveLength(1);
    as("alice"); expect((await (await mOne()).GET(req("GET"), ctx({ id: "nope" }))).status).toBe(404);
  });
  it("lists upcoming sessions soonest first, then recent past; very old ones are dropped", async () => {
    const later = await pub(sess({ title: "מאוחר", date: jd(Date.now() + 9 * DAY) }));
    const soon = await pub(sess({ title: "קרוב", date: jd(Date.now() + 2 * DAY) }));
    const old = await pub(past({ title: "ישן", date: jd(Date.now() - 200 * DAY) }));
    const recent = await pub(past({ title: "אחרון" }));
    const j = (await board("alice")).j;
    expect(j.items.map((x: any) => x.title)).toEqual(["קרוב", "מאוחר", "אחרון"]);
    expect(j.items.map((x: any) => x.phase)).toEqual(["upcoming", "upcoming", "ended"]);
    void later; void soon; void old; void recent;
  });
  it("never leaks attendee ids to members; admin sees attendees with names", async () => {
    const { id } = await pub(sess());
    await grantMember("alice"); await reg("alice", id, true);
    const seen = JSON.stringify((await board("alice")).j);
    expect(seen).not.toContain("attendeeIds"); expect(seen).not.toContain("admin1");
    as("admin1"); const d = await (await (await aOne()).GET(req("GET"), ctx({ id }))).json();
    expect(d.registeredCount).toBe(1); expect(d.attendees).toEqual([{ uid: "alice", name: "alice" }]); expect(d.attendeeIds).toBeUndefined();
  });
});

describe("entitlement and registration", () => {
  it("shows the entitlement, refuses registration without it, hides the join link until registered", async () => {
    const { id } = await pub(sess());
    let it = (await board("alice")).j.items[0];
    expect(it.entitled).toBe(false); expect(it.registered).toBe(false); expect(it.joinUrl).toBe("");
    expect((await reg("alice", id, true)).r.status).toBe(403);
    await grantMember("alice");
    it = (await board("alice")).j.items[0];
    expect(it.entitled).toBe(true); expect(it.joinUrl).toBe("");
    const r = await reg("alice", id, true);
    expect(r.r.status).toBe(200); expect(r.j.registered).toBe(true); expect(r.j.joinUrl).toBe("https://meet.example.com/abc");
    await grantMember("alice", false);
    expect((await board("alice")).j.items[0].joinUrl).toBe("");
  });
  it("free sessions are open to any signed-in user; paid ones need a purchase grant keyed by the session id", async () => {
    const free = await pub(sess({ access: "חינם", title: "חינם" }));
    expect((await reg("alice", free.id, true)).r.status).toBe(200);
    const paid = await pub(sess({ access: "רכישה נפרדת", price: 40, title: "בתשלום" }));
    await grantMember("bob");
    expect((await reg("bob", paid.id, true)).r.status).toBe(403);
    as("admin1"); await (await grants()).POST(req("POST", { uid: "bob", type: "purchase", contentId: paid.id, active: true }));
    expect((await reg("bob", paid.id, true)).r.status).toBe(200);
  });
  it("registration is idempotent (no double count) and cancelling restores the place", async () => {
    const { id } = await pub(sess({ capacity: 2 }));
    await grantMember("alice");
    await reg("alice", id, true); const again = await reg("alice", id, true);
    expect(again.j.spotsLeft).toBe(1);
    const off = await reg("alice", id, false);
    expect(off.j.registered).toBe(false); expect(off.j.spotsLeft).toBe(2);
    expect((await reg("alice", id, false)).r.status).toBe(200);
    expect((await reg("alice", id, "yes" as any)).r.status).toBe(400);
  });
  it("capacity is enforced and a freed place can be taken", async () => {
    const { id } = await pub(sess({ capacity: 2 }));
    for (const u of ["alice", "bob", "cara"]) await grantMember(u);
    expect((await reg("alice", id, true)).r.status).toBe(200);
    expect((await reg("bob", id, true)).r.status).toBe(200);
    const full = await reg("cara", id, true);
    expect(full.r.status).toBe(409); expect(full.j.code).toBe("session_full");
    expect((await board("cara")).j.items[0].full).toBe(true);
    await reg("alice", id, false);
    expect((await reg("cara", id, true)).r.status).toBe(200);
  });
  it("an ended session cannot be registered for; capacity cannot drop below the registered count", async () => {
    const { id } = await pub(sess({ capacity: 3 }));
    for (const u of ["alice", "bob"]) { await grantMember(u); await reg(u, id, true); }
    as("admin1"); const cur = await (await (await aOne()).GET(req("GET"), ctx({ id }))).json();
    const put = (b: any) => (async () => (await aOne()).PUT(req("PUT", b), ctx({ id })))();
    expect((await put({ ...sess({ capacity: 1 }), revision: cur.revision })).status).toBe(422);
    const ok = await put({ ...sess({ capacity: 2, title: "עודכן" }), revision: cur.revision });
    expect(ok.status).toBe(200);
    expect((await put({ ...sess(), revision: cur.revision })).status).toBe(409);
    const gone = await pub(past());
    await grantMember("cara");
    const r = await reg("cara", gone.id, true);
    expect(r.r.status).toBe(409); expect(r.j.code).toBe("session_ended");
  });
});

describe("cancel and unpublish", () => {
  it("cancel closes registration; only registered members still see the cancelled session", async () => {
    const { id, rev } = await pub(sess());
    for (const u of ["alice", "bob"]) await grantMember(u);
    await reg("alice", id, true);
    expect((await setStatus(id, "cancel", rev)).r.status).toBe(200);
    const a = (await board("alice")).j.items; expect(a).toHaveLength(1); expect(a[0].status).toBe("בוטל"); expect(a[0].joinUrl).toBe("");
    expect((await board("bob")).j.items).toHaveLength(0);
    as("bob"); expect((await (await mOne()).GET(req("GET"), ctx({ id }))).status).toBe(404);
    const r = await reg("bob", id, true); expect(r.r.status === 404 || r.j.code === "session_cancelled").toBe(true);
    expect((await reg("alice", id, false)).r.status).toBe(200);
    expect((await board("alice")).j.items).toHaveLength(0);
  });
  it("unpublish is refused while members are registered, allowed otherwise", async () => {
    const a = await pub(sess()); await grantMember("alice"); await reg("alice", a.id, true);
    expect((await setStatus(a.id, "unpublish", a.rev)).r.status).toBe(409);
    const b = await pub(sess());
    expect((await setStatus(b.id, "unpublish", b.rev)).r.status).toBe(200);
    expect((await board("alice")).j.items).toHaveLength(1);
  });
});

describe("recording in the content library", () => {
  it("is refused before the session starts and for drafts", async () => {
    const d = await create(sess()); as("admin1");
    expect((await (await aRec()).POST(req("POST", { url: "https://v.example.com/r" }), ctx({ id: d.j.id }))).status).toBe(409);
    const p = await pub(sess());
    expect((await (await aRec()).POST(req("POST", { url: "https://v.example.com/r" }), ctx({ id: p.id }))).status).toBe(409);
  });
  it("creates an ordinary library item with the session's access and links it back; updating reuses the same item", async () => {
    const { id } = await pub(past({ access: "חברים", title: "מפגש נובמבר" }));
    as("admin1");
    const bad = await (await aRec()).POST(req("POST", { url: "javascript:alert(1)" }), ctx({ id }));
    expect(bad.status).toBe(400);
    const r = await (await aRec()).POST(req("POST", { url: "https://video.example.com/rec1" }), ctx({ id }));
    expect(r.status).toBe(200); const { contentId } = await r.json();
    await grantMember("alice");
    // library: entitled member sees it; a non-member does not (same rule as every other item)
    as("alice");
    const lib = await (await (await contentList()).GET(req("GET"))).json();
    expect(lib.items.map((x: any) => x.id)).toContain(contentId);
    const item = await (await (await contentOne()).GET(req("GET"), ctx({ id: contentId }))).json();
    expect(item.kind).toBe("הקלטה"); expect(item.body).toContain("https://video.example.com/rec1");
    as("bob"); expect((await (await contentOne()).GET(req("GET"), ctx({ id: contentId }))).status).toBe(404);
    // board: recording reference only for the entitled
    expect((await board("alice")).j.items[0].recording).toEqual({ contentId, title: "הקלטה: מפגש נובמבר" });
    expect((await board("bob")).j.items[0].recording).toBeNull();
    // update
    as("admin1");
    const r2 = await (await aRec()).POST(req("POST", { url: "https://video.example.com/rec2", title: "הקלטה מתוקנת" }), ctx({ id }));
    expect((await r2.json()).contentId).toBe(contentId);
    as("alice"); const again = await (await (await contentOne()).GET(req("GET"), ctx({ id: contentId }))).json();
    expect(again.body).toContain("rec2"); expect(again.title).toBe("הקלטה מתוקנת");
    expect(st.fs.data.get(`contentItems/${contentId}`).sessionId).toBe(id);
    const all = [...st.fs.data.keys()].filter((k) => k.startsWith("contentItems/"));
    expect(all).toHaveLength(1);
  });
});

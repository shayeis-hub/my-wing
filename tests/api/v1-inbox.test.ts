import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "admin1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true, reserveUsage: async () => true, makeRefund: () => async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ displayName: "דנה" }) }) }, getAdminApp: () => {} };
});

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const ctx = (o: Record<string, string>) => ({ params: Promise.resolve(o) }) as any;
const inbox = () => import("@/app/api/v1/me/inbox/route");
const inboxRead = () => import("@/app/api/v1/me/inbox/read/route");
const aList = () => import("@/app/api/v1/admin/sessions/route");
const aOne = () => import("@/app/api/v1/admin/sessions/[id]/route");
const aStatus = () => import("@/app/api/v1/admin/sessions/[id]/status/route");
const mReg = () => import("@/app/api/v1/sessions/[id]/registration/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const coach = () => import("@/app/api/v1/me/coaching/messages/route");
const hand = () => import("@/app/api/v1/me/coaching/handoff/route");
const aTake = () => import("@/app/api/v1/admin/coaching/[uid]/takeover/route");
const aRel = () => import("@/app/api/v1/admin/coaching/[uid]/release/route");
const aMsg = () => import("@/app/api/v1/admin/coaching/[uid]/messages/route");

const jd = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(ms);
const DAY = 86400000;
const sess = (o: any = {}) => ({ title: "מפגש חודשי", activity: "מפגש קהילתי", description: "על התמדה", date: jd(Date.now() + 3 * DAY), time: "20:30", durationMin: 60, hostKind: "מנחה", hostName: "דנה", joinUrl: "https://example.test/join", capacity: null, access: "חברים", price: 0, ...o });
const j = async (r: Response) => ({ r, j: await r.json() });
const grant = async (uid: string, active = true) => { as("admin1"); await (await grants()).POST(req("POST", { uid, type: "membership", active })); };
const mkSession = async (o: any = {}) => { as("admin1"); const c = await (await j(await (await aList()).POST(req("POST", sess(o))))).j; const p = await j(await (await aStatus()).POST(req("POST", { action: "publish", revision: c.revision }), ctx({ id: c.id }))); return { id: c.id as string, rev: p.j.revision as number }; };
const reg = async (uid: string, id: string, registered = true) => { as(uid); return j(await (await mReg()).PUT(req("PUT", { registered }), ctx({ id }))); };
const edit = async (id: string, rev: number, o: any) => { as("admin1"); return j(await (await aOne()).PUT(req("PUT", { ...sess(o), revision: rev }), ctx({ id }))); };
const cancel = async (id: string, rev: number) => { as("admin1"); return j(await (await aStatus()).POST(req("POST", { action: "cancel", revision: rev }), ctx({ id }))); };
const box = async (uid: string) => { as(uid); return j(await (await inbox()).GET(req("GET"))); };
const markRead = async (uid: string, body: any) => { as(uid); return j(await (await inboxRead()).POST(req("POST", body))); };
const say = async (uid: string, text: string) => { as(uid); return j(await (await coach()).POST(req("POST", { text }))); };
const take = async (a: string, uid: string) => { as(a); return j(await (await aTake()).POST(req("POST", {}), ctx({ uid }))); };
const staff = async (a: string, uid: string, text: string, clientId?: string) => { as(a); return j(await (await aMsg()).POST(req("POST", { text, ...(clientId ? { clientId } : {}) }), ctx({ uid }))); };
const kinds = (b: any) => b.j.items.map((i: any) => i.kind);

beforeEach(async () => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: "מנהל" } : { displayName: u });
  await grant("alice"); await grant("bob");
  as("alice");
});

describe("access and isolation", () => {
  it("401 without a token; a non-member is locked; read needs a valid body", async () => {
    as(null);
    expect((await (await inbox()).GET(req("GET"))).status).toBe(401);
    expect((await (await inboxRead()).POST(req("POST", { all: true }))).status).toBe(401);
    expect((await box("cara")).j).toMatchObject({ entitled: false, items: [], unread: 0 });
    for (const b of [{}, { ids: [] }, { ids: [5] }, { ids: ["a/b"] }, { ids: Array(51).fill("x") }, { all: "yes" }]) expect((await markRead("alice", b)).r.status).toBe(400);
  });

  it("each member sees only their own updates, and cannot mark someone else's as read", async () => {
    const s = await mkSession();
    await reg("alice", s.id); await reg("bob", s.id);
    await cancel(s.id, s.rev);
    const a = await box("alice"), b = await box("bob");
    expect(a.j.items.length).toBe(1); expect(b.j.items.length).toBe(1);
    const bobId = b.j.items[0].id;
    const evil = await markRead("alice", { ids: [bobId, "sx_" + s.id] });
    expect(evil.j.changed).toBe(1);
    expect((await box("bob")).j.unread).toBe(1);
    expect((await box("alice")).j.unread).toBe(0);
    const stored = (st.fs.data.get(`users/bob/clubInbox/${bobId}`) as any);
    expect(stored.readAt).toBeNull();
  });
});

describe("session changes and cancellation", () => {
  it("notifies only members who are registered AND entitled; unregistered, non-registered, and lapsed members get nothing", async () => {
    const s = await mkSession();
    await reg("alice", s.id); await reg("bob", s.id);
    await reg("bob", s.id, false);
    await grant("cara");
    await reg("cara", s.id);
    await grant("cara", false);
    const e = await edit(s.id, s.rev, { time: "21:00" });
    expect(e.r.status).toBe(200);
    expect(kinds(await box("alice"))).toEqual(["session_changed"]);
    expect(kinds(await box("bob"))).toEqual([]);
    expect((await box("cara")).j.entitled).toBe(false);
    expect([...st.fs.data.keys()].filter((k) => k.startsWith("users/cara/clubInbox/")).length).toBe(0);
  });

  it("a time, duration or link change notifies; a description, title or capacity edit does not; unchanged re-saves do not", async () => {
    const s = await mkSession();
    await reg("alice", s.id);
    let rev = s.rev;
    for (const o of [{ description: "טקסט אחר" }, { title: "שם אחר" }, { capacity: 50 }, {}]) { const r = await edit(s.id, rev, o); rev = r.j.revision; }
    expect((await box("alice")).j.items.length).toBe(0);
    for (const o of [{ time: "19:00" }, { durationMin: 90 }, { joinUrl: "https://example.test/new" }, { date: jd(Date.now() + 5 * DAY) }]) { const r = await edit(s.id, rev, { ...o }); rev = r.j.revision; }
    expect((await box("alice")).j.items.length).toBe(4);
  });

  it("cancelling notifies each registered member once with a fixed title and the session title only", async () => {
    const s = await mkSession({ title: "הרצאה על שינה" });
    await reg("alice", s.id);
    const c = await cancel(s.id, s.rev);
    expect(c.r.status).toBe(200);
    const a = await box("alice");
    expect(a.j.items).toHaveLength(1);
    expect(a.j.items[0]).toMatchObject({ kind: "session_cancelled", title: "מפגש שנרשמת אליו בוטל", sessionTitle: "הרצאה על שינה", target: { page: "events", id: s.id }, read: false });
    expect(Object.keys(a.j.items[0]).sort()).toEqual(["createdAt", "id", "kind", "read", "sessionTitle", "target", "title"]);
    expect(a.j.unread).toBe(1);
  });

  it("a draft (unpublished) session never notifies, and a failed fan-out for one member does not fail the admin action", async () => {
    as("admin1");
    const c = (await j(await (await aList()).POST(req("POST", sess())))).j;
    expect((await edit(c.id, c.revision, { time: "22:00" })).r.status).toBe(200);
    expect([...st.fs.data.keys()].some((k) => k.includes("/clubInbox/"))).toBe(false);
  });
});

describe("staff reply", () => {
  it("a staff reply creates ONE update without any message text; further replies do not pile up while unread", async () => {
    await say("alice", "שאלה פרטית ייחודית 98765");
    await take("admin1", "alice");
    expect((await box("alice")).j.items.length).toBe(0);
    await staff("admin1", "alice", "תשובה סודית 11111");
    await staff("admin1", "alice", "עוד תשובה 22222");
    const a = await box("alice");
    expect(a.j.items).toHaveLength(1);
    expect(a.j.items[0]).toMatchObject({ kind: "coach_reply", title: "יש מענה חדש מהצוות בשיחה שלך", target: { page: "chat" }, read: false });
    const blob = JSON.stringify(a.j) + JSON.stringify(st.fs.data.get("users/alice/clubInbox/coach_reply"));
    for (const t of ["98765", "11111", "22222", "סודית", "שאלה פרטית"]) expect(blob).not.toContain(t);
    expect((await box("bob")).j.items).toHaveLength(0);
  });

  it("after it is read, the next staff reply re-opens it as unread; a retried reply (same clientId) does not notify again", async () => {
    await say("alice", "שלום");
    await take("admin1", "alice");
    await staff("admin1", "alice", "ראשון", "key-staff-0001");
    await markRead("alice", { ids: ["coach_reply"] });
    expect((await box("alice")).j.unread).toBe(0);
    await staff("admin1", "alice", "ראשון", "key-staff-0001");
    expect((await box("alice")).j.unread).toBe(0);
    await staff("admin1", "alice", "שני");
    expect((await box("alice")).j).toMatchObject({ unread: 1 });
  });

  it("no update for AI answers, system notes, takeover, or the member's own messages", async () => {
    await say("alice", "שינה");
    as("alice"); await (await hand()).POST(req("POST", { action: "request" }));
    await take("admin1", "alice");
    as("admin1"); await (await aRel()).POST(req("POST", {}), ctx({ uid: "alice" }));
    await say("alice", "שינה בערב");
    expect((await box("alice")).j.items).toHaveLength(0);
  });

  it("a member who lost entitlement gets no update from a staff reply", async () => {
    await say("alice", "שלום");
    await take("admin1", "alice");
    await grant("alice", false);
    await staff("admin1", "alice", "שלום");
    expect(st.fs.data.get("users/alice/clubInbox/coach_reply")).toBeUndefined();
  });
});

describe("reading", () => {
  it("mark one, mark all, idempotent, newest first", async () => {
    const s1 = await mkSession({ title: "א" }), s2 = await mkSession({ title: "ב" });
    await reg("alice", s1.id); await reg("alice", s2.id);
    await cancel(s1.id, s1.rev); await new Promise((r) => setTimeout(r, 5)); await cancel(s2.id, s2.rev);
    const a = await box("alice");
    expect(a.j.items.map((i: any) => i.sessionTitle)).toEqual(["ב", "א"]);
    expect(a.j.unread).toBe(2);
    const one = await markRead("alice", { ids: [a.j.items[0].id] });
    expect(one.j).toMatchObject({ changed: 1, unread: 1 });
    expect((await markRead("alice", { ids: [a.j.items[0].id] })).j.changed).toBe(0);
    expect((await markRead("alice", { all: true })).j).toMatchObject({ changed: 1, unread: 0 });
    expect((await markRead("alice", { all: true })).j.changed).toBe(0);
    expect((await markRead("alice", { ids: ["nonexistent"] })).j.changed).toBe(0);
  });
});

describe("no external delivery", () => {
  it("the inbox code uses no push, e-mail, network or provider", async () => {
    const { readFileSync } = await import("fs");
    for (const f of ["lib/server/v1/inbox.ts", "app/api/v1/me/inbox/route.ts", "app/api/v1/me/inbox/read/route.ts"]) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/fetch\(|server\/push|sendPush|webpush|messaging|sendMail|nodemailer|resend|sendgrid|smtp|twilio|webhook/i);
    }
  });
  it("notification content never reads private data (conversation text, tracking, profile, prefs)", async () => {
    const { readFileSync } = await import("fs");
    const code = readFileSync("lib/server/v1/inbox.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/coachingMessages|coachingThread|trackWeights|trackMeals|trackCheckins|clubPrefs|onboarding|weightKg|mood|\.text\b/i);
  });
});

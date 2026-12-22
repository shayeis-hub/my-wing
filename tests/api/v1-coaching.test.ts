import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { LocalCoachingAi, type CoachingAiProvider } from "@/lib/server/v1/coachingAi";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; used: number; quota: number; rate: boolean; provider: CoachingAiProvider | null; calls: any[] } =
  { uid: "admin1", fs: makeFs(), used: 0, quota: 30, rate: true, provider: null, calls: [] };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({
  allowRate: async () => st.rate,
  reserveUsage: async (_u: string, _d: string, _f: string, n: number, lim: number) => { if (st.used + n > lim || st.used + n > st.quota) return false; st.used += n; return true; },
  makeRefund: () => async () => { st.used = Math.max(0, st.used - 1); return true; },
}));
const ctxSt: { reply: { ok: boolean; status: number; json: any } | null; calls: string[] } = { reply: null, calls: [] };
vi.mock("@/lib/server/clubLinkClient", () => ({ wingpactCoachContext: async (appUid: string) => { ctxSt.calls.push(appUid); return ctxSt.reply; } }));
vi.mock("@/lib/server/v1/coachingAi", async (orig) => {
  const m: any = await orig();
  return { ...m, getCoachingAi: () => st.provider ?? new m.LocalCoachingAi() };
});
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async (u: string) => ({ displayName: u === "admin1" ? "דנה" : u === "admin2" ? "רון" : null }) }) }, getAdminApp: () => {} };
});

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const me = () => import("@/app/api/v1/me/coaching/route");
const msgs = () => import("@/app/api/v1/me/coaching/messages/route");
const hand = () => import("@/app/api/v1/me/coaching/handoff/route");
const aList = () => import("@/app/api/v1/admin/coaching/route");
const aOne = () => import("@/app/api/v1/admin/coaching/[uid]/route");
const aTake = () => import("@/app/api/v1/admin/coaching/[uid]/takeover/route");
const aRel = () => import("@/app/api/v1/admin/coaching/[uid]/release/route");
const aMsg = () => import("@/app/api/v1/admin/coaching/[uid]/messages/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const ctx = (uid: string) => ({ params: Promise.resolve({ uid }) });
const j = async (r: Response) => ({ r, j: await r.json() });

const getMe = async (uid: string) => { as(uid); return j(await (await me()).GET(req("GET"))); };
const say = async (uid: string, text: string, clientId?: string) => { as(uid); return j(await (await msgs()).POST(req("POST", { text, ...(clientId ? { clientId } : {}) }))); };
const handoff = async (uid: string, action: string) => { as(uid); return j(await (await hand()).POST(req("POST", { action }))); };
const take = async (admin: string, uid: string) => { as(admin); return j(await (await aTake()).POST(req("POST", {}), ctx(uid))); };
const release = async (admin: string, uid: string) => { as(admin); return j(await (await aRel()).POST(req("POST", {}), ctx(uid))); };
const staff = async (admin: string, uid: string, text: string, clientId?: string) => { as(admin); return j(await (await aMsg()).POST(req("POST", { text, ...(clientId ? { clientId } : {}) }), ctx(uid))); };
const list = async (admin: string) => { as(admin); return j(await (await aList()).GET(req("GET"))); };
const member = async (uid: string) => { as("admin1"); await (await grants()).POST(req("POST", { uid, type: "membership", active: true })); };
const content = (id: string, o: any = {}) => st.fs.data.set(`contentPublished/${id}`, { title: id, kind: "מאמר", topic: "הרגלים", access: "חברים", summary: "", ...o });
const texts = (v: any) => v.messages.map((m: any) => `${m.author}:${m.text}`);

beforeEach(async () => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs(); st.used = 0; st.quota = 30; st.rate = true; st.provider = null; st.calls = []; ctxSt.reply = null; ctxSt.calls = [];
  for (const [u, role] of [["admin1", "admin"], ["admin2", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  await member("alice"); await member("bob");
  for (const u of ["alice", "bob"]) st.fs.data.set(`users/${u}/coachingConsent/chat`, { granted: true, version: "2026-12-22" });
  content("c-sleep", { title: "שינה טובה בערב", topic: "שינה", summary: "שגרת ערב שקטה לשינה טובה" });
  content("c-paid", { title: "קורס שינה מתקדם", topic: "שינה", summary: "שינה מתקדמת", access: "רכישה נפרדת" });
  as("alice");
});

describe("access and privacy", () => {
  it("401 without a token; a non-member is locked and cannot write; admin routes are admin only", async () => {
    as(null);
    expect((await (await me()).GET(req("GET"))).status).toBe(401);
    expect((await (await msgs()).POST(req("POST", { text: "hi" }))).status).toBe(401);
    const locked = await getMe("cara");
    expect(locked.j).toMatchObject({ entitled: false });
    expect(locked.j.messages).toBeUndefined();
    expect((await say("cara", "שלום")).r.status).toBe(403);
    expect((await handoff("cara", "request")).r.status).toBe(403);
    expect((await list("alice")).r.status).toBe(403);
    expect((await take("alice", "alice")).r.status).toBe(403);
    expect((await staff("alice", "alice", "x")).r.status).toBe(403);
    expect([...st.fs.data.keys()].some((k) => k.startsWith("users/cara/coaching"))).toBe(false);
  });

  it("each member sees only their own conversation (a uid in the body or query changes nothing)", async () => {
    await say("alice", "הסוד של אליס על שינה");
    await say("bob", "שאלה של בוב על שינה");
    const a = await getMe("alice"), b = await getMe("bob");
    expect(JSON.stringify(a.j)).not.toContain("בוב");
    expect(JSON.stringify(b.j)).not.toContain("אליס");
    as("bob");
    const r = await j(await (await msgs()).POST(req("POST", { text: "hi", uid: "alice", userId: "alice" })));
    expect([...st.fs.data.keys()].filter((k) => k.startsWith("users/alice/coachingMessages/")).length).toBe(a.j.messages.length);
    expect(r.r.status).toBe(201);
  });

  it("the staff list has status only, never message text; unknown conversation is 404; bad ids are 400", async () => {
    await say("alice", "טקסט פרטי ייחודי 12345");
    await handoff("alice", "request");
    const l = await list("admin1");
    expect(JSON.stringify(l.j)).not.toContain("12345");
    expect(l.j.items[0]).toMatchObject({ uid: "alice", mode: "waiting" });
    as("admin1");
    expect((await (await aOne()).GET(req("GET"), ctx("nobody"))).status).toBe(404);
    expect((await (await aOne()).GET(req("GET"), ctx("../x"))).status).toBe(400);
  });

  it("the AI sees only the member's own words and club content they may read: no profile, weight, mood, notes or paid items", async () => {
    st.fs.data.set("users/alice/trackWeights/w1", { weightKg: 91.7 });
    st.fs.data.set("users/alice/clubPrefs/main", { note: "הערה אישית סודית" });
    st.fs.data.set("users/alice", { displayName: "alice", profile: { goal: "מטרה סודית" }, mood: "עצוב" });
    let seen: any = null;
    st.provider = { name: "spy", reply: async (i) => { seen = i; return { text: "ok", sourceIds: [] }; } };
    await say("alice", "איך משפרים שינה?");
    const blob = JSON.stringify(seen);
    for (const s of ["91.7", "סודית", "עצוב", "c-paid", "קורס שינה מתקדם"]) expect(blob).not.toContain(s);
    expect(seen.sources.map((x: any) => x.id)).toEqual(["c-sleep"]);
    expect(seen.text).toBe("איך משפרים שינה?");
  });

  it("a personal detail the member typed themselves may appear in their own reply path (it is their message), and nothing else is added", async () => {
    let seen: any = null;
    st.provider = { name: "spy", reply: async (i) => { seen = i; return { text: "ok", sourceIds: [] }; } };
    await say("alice", "המשקל שלי 80 ואני עייפה");
    expect(seen.text).toContain("80");
    expect(Object.keys(seen).sort()).toEqual(["history", "sources", "text"]);
  });
});

describe("conversation and history", () => {
  it("saves member and AI messages and keeps them after a fresh read (refresh / sign in again)", async () => {
    const s = await say("alice", "איך משפרים שינה בערב?");
    expect(s.r.status).toBe(201);
    expect(s.j.result.aiDelivered).toBe(true);
    const again = await getMe("alice");
    expect(texts(again.j)[0]).toBe("member:איך משפרים שינה בערב?");
    expect(again.j.messages[1]).toMatchObject({ author: "ai", sourceIds: ["c-sleep"] });
    expect(again.j.messages[1].text).toContain("שינה טובה בערב");
    expect(again.j.thread.mode).toBe("ai");
    expect(again.j.messages.map((m: any) => m.seq)).toEqual([1, 2]);
  });

  it("does not invent content: no matching published item gives an honest 'no content' answer; medical questions are referred", async () => {
    const a = await say("alice", "מה דעתכם על קורס צלילה בדרום אמריקה?");
    expect(a.j.messages[1].author).toBe("ai");
    expect(a.j.messages[1].sourceIds).toEqual([]);
    expect(a.j.messages[1].text).toContain("אין לי תוכן מתאים");
    const m = await say("alice", "יש לי כאב בברך");
    expect(m.j.messages[3].text).toContain("רופא");
    expect(m.j.messages[3].sourceIds).toEqual([]);
  });

  it("a retried send with the same clientId is saved once and the AI answers once", async () => {
    await say("alice", "שינה בערב", "client-key-0001");
    const r = await say("alice", "שינה בערב", "client-key-0001");
    expect(r.r.status).toBe(200);
    expect(r.j.result.replay).toBe(true);
    expect(r.j.messages.filter((m: any) => m.author === "member").length).toBe(1);
    expect(r.j.messages.filter((m: any) => m.author === "ai").length).toBe(1);
  });

  it("validates text and clientId", async () => {
    for (const t of ["", "   ", "x".repeat(1001), 5, null]) expect((await say("alice", t as any)).r.status).toBe(400);
    as("alice");
    expect((await j(await (await msgs()).POST(req("POST", { text: "ok", clientId: "bad id!" })))).r.status).toBe(400);
  });

  it("per-user rate limit answers 429 and the daily AI quota is explained in the thread (the member message is still saved)", async () => {
    st.rate = false;
    expect((await say("alice", "שלום")).r.status).toBe(429);
    st.rate = true; st.quota = 0;
    const q = await say("alice", "שינה");
    expect(q.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "quota" });
    expect(q.j.messages.map((m: any) => m.author)).toEqual(["member", "system"]);
  });

  it("a provider failure or timeout leaves a clear note, refunds the quota, and sends no AI reply", async () => {
    st.provider = { name: "boom", reply: async () => { throw new Error("down"); } };
    const e = await say("alice", "שינה");
    expect(e.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "error" });
    expect(e.j.messages.map((m: any) => m.author)).toEqual(["member", "system"]);
    expect(st.used).toBe(0);
    const { sendMemberMessage } = await import("@/lib/server/v1/coaching");
    const slow: CoachingAiProvider = { name: "slow", reply: () => new Promise(() => {}) };
    const r = await sendMemberMessage("bob", false, "שינה", null, slow, 20);
    expect(r.aiSkipped).toBe("error");
  });
});

describe("request a human", () => {
  it("moves the thread to waiting, shows it to the member and staff, and stops the AI from answering", async () => {
    await say("alice", "שינה בערב");
    const h = await handoff("alice", "request");
    expect(h.j.thread.mode).toBe("waiting");
    expect(h.j.thread.requestedAt).toBeTruthy();
    const after = await say("alice", "מישהו יענה לי?");
    expect(after.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "mode" });
    expect(after.j.messages.at(-1).author).toBe("member");
    const l = await list("admin1");
    expect(l.j.summary.waiting).toBe(1);
    expect(l.j.items[0]).toMatchObject({ uid: "alice", mode: "waiting", awaitingStaff: true });
  });

  it("moves the thread to waiting when the message itself asks for a person, without calling the AI", async () => {
    const r = await say("alice", "רוצה לדבר עם נציג אנושי");
    expect(r.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "handoff" });
    expect(r.j.messages.at(-1)).toMatchObject({ author: "system" });
    expect(r.j.messages.filter((m: any) => m.author === "ai").length).toBe(0);
    const l = await list("admin1");
    expect(l.j.items[0]).toMatchObject({ uid: "alice", mode: "waiting", awaitingStaff: true });
    const again = await say("alice", "תעבירו אותי לנציג");
    expect(again.j.result).toMatchObject({ aiSkipped: "mode" });
  });

  it("shows staff the member's name from the sign-in profile when the users document has none", async () => {
    st.fs.data.set("users/admin2", { role: "admin" });
    await say("admin2", "שינה בערב");
    const l = await list("admin1");
    expect(l.j.items.find((i: any) => i.uid === "admin2")).toMatchObject({ displayName: "רון" });
  });

  it("does not hand off on a negated or ordinary message", async () => {
    const r = await say("alice", "אני לא רוצה לדבר עם הצוות, רק לשאול על שינה");
    expect(r.j.result.aiSkipped).not.toBe("handoff");
    const l = await list("admin1");
    expect(l.j.items[0]).toMatchObject({ uid: "alice", mode: "ai" });
  });

  it("is idempotent, can be cancelled by the member, and the waiting list is oldest request first", async () => {
    const a = await handoff("alice", "request"), b = await handoff("alice", "request");
    expect(b.j.changed).toBe(false);
    expect(a.j.messages.filter((m: any) => m.author === "system").length).toBe(1);
    await handoff("bob", "request");
    const l = await list("admin1");
    expect(l.j.items.map((x: any) => x.uid)).toEqual(["alice", "bob"]);
    const c = await handoff("alice", "cancel");
    expect(c.j.thread.mode).toBe("ai");
    expect((await list("admin1")).j.summary).toMatchObject({ waiting: 1, ai: 1 });
    expect((await handoff("alice", "nonsense")).r.status).toBe(400);
  });
});

describe("staff takeover and return to AI", () => {
  it("staff takes over, replies, the member sees the staff reply and the state; the AI stays silent", async () => {
    await handoff("alice", "request");
    const t = await take("admin1", "alice");
    expect(t.j.thread).toMatchObject({ mode: "human", assignedName: "דנה", assignedToMe: true });
    const s = await staff("admin1", "alice", "שלום, אני כאן");
    expect(s.r.status).toBe(201);
    const v = await getMe("alice");
    expect(v.j.thread).toMatchObject({ mode: "human", assignedName: "דנה" });
    expect(v.j.messages.at(-1)).toMatchObject({ author: "staff", text: "שלום, אני כאן", by: "דנה" });
    expect(texts(v.j).join("|")).toContain("system:השיחה הועברה לטיפול דנה מהצוות.");
    const m = await say("alice", "תודה, שאלה על שינה");
    expect(m.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "mode" });
    expect(m.j.messages.filter((x: any) => x.author === "ai").length).toBe(0);
    const l = await list("admin1");
    expect(l.j.items[0]).toMatchObject({ uid: "alice", mode: "human", awaitingStaff: true });
    await staff("admin1", "alice", "ממשיכה לעזור");
    expect((await list("admin1")).j.items[0].awaitingStaff).toBe(false);
  });

  it("only the admin who holds the conversation may reply; a second admin gets 409; staff cannot reply without taking over", async () => {
    await say("alice", "שלום");
    expect((await staff("admin1", "alice", "לפני השתלטות")).r.status).toBe(409);
    await take("admin1", "alice");
    expect((await take("admin2", "alice")).r.status).toBe(409);
    expect((await staff("admin2", "alice", "מתחזה")).r.status).toBe(409);
    expect((await take("admin1", "alice")).j.changed).toBe(false);
    expect((await staff("admin1", "alice", "ok")).r.status).toBe(201);
    // any admin may hand a conversation back to the AI (supervisor action); afterwards the former holder can no longer reply
    expect((await release("admin2", "alice")).j.thread.mode).toBe("ai");
    expect((await staff("admin1", "alice", "late")).r.status).toBe(409);
  });

  it("release returns the conversation to the AI, which answers new messages again; history is kept", async () => {
    await handoff("alice", "request");
    await take("admin1", "alice");
    await staff("admin1", "alice", "נפגש בשבוע הבא");
    const rel = await release("admin1", "alice");
    expect(rel.j.thread).toMatchObject({ mode: "ai", assignedName: null });
    const m = await say("alice", "שינה בערב");
    expect(m.j.result.aiDelivered).toBe(true);
    const v = await getMe("alice");
    const all = texts(v.j).join("|");
    expect(all).toContain("staff:נפגש בשבוע הבא");
    expect(all).toContain("השיחה חזרה לעוזר התוכן");
    expect(v.j.messages.at(-1).author).toBe("ai");
    expect((await staff("admin1", "alice", "אחרי שחרור")).r.status).toBe(409);
  });

  it("a staff reply retried with the same clientId is saved once", async () => {
    await say("alice", "שלום");
    await take("admin1", "alice");
    await staff("admin1", "alice", "היי", "staff-key-0001");
    const r = await staff("admin1", "alice", "היי", "staff-key-0001");
    expect(r.r.status).toBe(200);
    expect(r.j.messages.filter((m: any) => m.author === "staff").length).toBe(1);
  });

  it("AI-04: an AI reply that finishes AFTER staff took over is discarded and the quota is refunded", async () => {
    let release_!: () => void;
    st.provider = { name: "late", reply: () => new Promise((res) => { release_ = () => res({ text: "תשובה מאוחרת", sourceIds: [] }); }) };
    as("alice");
    const pending = (await msgs()).POST(req("POST", { text: "שינה בערב" }));
    await new Promise((r) => setTimeout(r, 50));
    await take("admin1", "alice");
    release_();
    const res = await j(await pending);
    expect(res.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "superseded" });
    const v = await getMe("alice");
    expect(texts(v.j).join("|")).not.toContain("תשובה מאוחרת");
    expect(st.used).toBe(0);
  });

  it("an AI reply that finishes after the member asked for a human is also discarded", async () => {
    let release_!: () => void;
    st.provider = { name: "late", reply: () => new Promise((res) => { release_ = () => res({ text: "תשובה מאוחרת", sourceIds: [] }); }) };
    as("alice");
    const pending = (await msgs()).POST(req("POST", { text: "שינה בערב" }));
    await new Promise((r) => setTimeout(r, 50));
    await handoff("alice", "request");
    release_();
    expect((await j(await pending)).j.result.aiSkipped).toBe("superseded");
  });
});

describe("provider boundary", () => {
  it("only the local provider can be selected; anything else is refused instead of calling a paid service", async () => {
    const real: any = await vi.importActual("@/lib/server/v1/coachingAi");
    expect(real.getCoachingAi({}).name).toBe("local");
    expect(() => real.getCoachingAi({ COACHING_AI_PROVIDER: "hosted" })).toThrow(/not connected/);
  });
  it("the local provider makes no network calls", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    await new LocalCoachingAi().reply({ text: "שינה", history: [], sources: [{ id: "a", title: "שינה", kind: "מאמר", topic: "שינה", summary: "x" }] });
    expect(f).not.toHaveBeenCalled();
    f.mockRestore();
  });
});

const CTX = { consent: true, context: { windowDays: 14, from: "2026-12-04", to: "2026-12-17", loggedDays: 9, meals: null, mood: { entries: 5, average: 4, trend: "up" }, steps: null, workouts: null } };
const paid = (usedPersonal: boolean) => { st.provider = { name: "paid", reply: async (i: any) => { st.calls.push(i.personal ?? null); return { text: "תשובה", sourceIds: ["c-sleep"], ...(usedPersonal ? { usedPersonal: true } : {}) }; } }; };
const lastAi = (v: any) => v.messages.filter((m: any) => m.author === "ai").at(-1);
const connect = (appUid: string | null = "appuid1") => st.fs.data.set("clubWingSeats/alice", appUid ? { status: "מחובר", appUid } : { status: "שמור" });

describe("personal context in the assistant flow", () => {
  it("gives a connected, consenting member's summary to a hosted provider and marks the answer as personalized only when the model used it", async () => {
    connect(); ctxSt.reply = { ok: true, status: 200, json: CTX }; paid(true);
    const r = await say("alice", "שינה");
    expect(ctxSt.calls).toEqual(["appuid1"]);
    expect(st.calls[0]).toMatchObject({ loggedDays: 9, mood: { average: 4, trend: "up" } });
    expect(lastAi(r.j)).toMatchObject({ contextUsed: true });
    paid(false);
    const r2 = await say("alice", "שינה שוב");
    expect(r2.j.messages.filter((m: any) => m.author === "ai")).toHaveLength(2);
    expect(r2.j.messages.filter((m: any) => m.contextUsed)).toHaveLength(1);
  });
  it("answers without it when there is no connected app account, no consent, a failure, or a slow or odd reply", async () => {
    paid(true);
    connect(null);
    await say("alice", "שינה");
    expect(ctxSt.calls).toEqual([]);
    connect();
    for (const reply of [{ ok: true, status: 200, json: { consent: false, reason: "no_consent" } }, { ok: false, status: 503, json: {} }, null, { ok: true, status: 200, json: { consent: true, context: { loggedDays: "x" } } }]) {
      ctxSt.reply = reply;
      const r = await say("alice", "שינה " + Math.random());
      expect(lastAi(r.j)).toMatchObject({ text: "תשובה" });
      expect(lastAi(r.j).contextUsed).toBeUndefined();
    }
    expect(st.calls.every((c: unknown) => c === null)).toBe(true);
  });
  it("never asks the app for the summary when the answer comes from the local provider", async () => {
    connect(); ctxSt.reply = { ok: true, status: 200, json: CTX };
    await say("alice", "שינה");
    expect(ctxSt.calls).toEqual([]);
  });
});

describe("static guards", () => {
  it("coaching files use only their own quota counter and never reach the meal-analysis AI code or the paid SDK", async () => {
    const { readFileSync } = await import("fs");
    for (const f of ["lib/server/v1/coaching.ts", "lib/server/v1/coachingAi.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/lib\/ai\/|@anthropic|analyzeMeal|generatePersonalDaySummary|mealPhotos|mealText|closeDay|fetch\(|process\.env\.[A-Z_]*KEY/);
    }
    expect(readFileSync("lib/server/v1/coaching.ts", "utf8")).toMatch(/"clubCoachAi"/);
  });
  it("the AI input never touches tracking, profile, onboarding or preference data", async () => {
    const { readFileSync } = await import("fs");
    const src = readFileSync("lib/server/v1/coaching.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/trackWeights|trackMeals|trackCheckins|trackActivity|clubPrefs|onboarding|weightKg|mood/i);
  });
});

describe("approved interface copy", () => {
  it("pins the approved wording and keeps retired terms out of the coaching server files", async () => {
    const { readFileSync } = await import("fs");
    const all = ["lib/server/v1/coaching.ts", "lib/server/v1/coachingAi.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
    for (const t of ["העוזר החכם", "מענה אנושי", "השתלט", "מצאתי", "הצטרף/ה", "ואני לא רוצה"]) expect(all, t).not.toContain(t);
    for (const t of [
      "הבקשה למענה מהצוות נרשמה. מישהו מהצוות יענה כאן.", "הבקשה בוטלה. חזרה לעוזר התוכן.", "השיחה חזרה לעוזר התוכן.", "השיחה הועברה לטיפול הצוות.",
      "הגעת למגבלת ההודעות היומית של עוזר התוכן. אפשר לבקש מענה מהצוות, או לנסות שוב מחר.", 
      "זו שאלה שכדאי להפנות לגורם מקצועי, ולכן לא אנחש. אפשר לבקש מענה מהצוות. בנושא רפואי כדאי להתייעץ גם עם רופא או רופאה.",
      "במועדון יש תוכן שעשוי לעזור בנושא:", "אפשר לבקש מענה מהצוות בכל רגע."]) expect(all, t).toContain(t);
    const r = await say("alice", "יש לי כאב בברך");
    expect(r.j.messages[1].text).toBe("זו שאלה שכדאי להפנות לגורם מקצועי, ולכן לא אנחש. אפשר לבקש מענה מהצוות. בנושא רפואי כדאי להתייעץ גם עם רופא או רופאה.");
    await take("admin1", "alice");
    expect(texts((await getMe("alice")).j).join("|")).toContain("system:השיחה הועברה לטיפול דנה מהצוות.");
  });
});

describe("gateway limits in the coaching flow", () => {
  it("explains an used-up monthly quota in the thread and does not consume the daily one", async () => {
    st.fs.data.set("users/alice/aiMonthly/" + new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(new Date()), { clubCoachAi: 300 });
    const r = await say("alice", "שינה");
    expect(r.j.result).toMatchObject({ aiDelivered: false, aiSkipped: "quota" });
    expect(texts(r.j)[1]).toContain("לחודש");
    expect(st.used).toBe(0);
  });

  it("a failed provider call gives the monthly message back too", async () => {
    st.provider = { name: "boom", reply: async () => { throw new Error("down"); } };
    await say("alice", "שינה");
    const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(new Date());
    expect(st.fs.data.get(`users/alice/aiMonthly/${month}`)?.clubCoachAi).toBe(0);
  });

  it("the kill switch makes a paid provider answer through the local one and reports it", async () => {
    process.env.AI_KILL_SWITCH = "1";
    try {
      st.provider = { name: "paid", reply: async () => { st.calls.push("paid"); return { text: "paid reply", sourceIds: [] }; } };
      const r = await say("alice", "שינה");
      expect(r.j.result).toMatchObject({ aiDelivered: true, aiDegraded: "killed" });
      expect(st.calls).toEqual([]);
      expect(texts(r.j).join("\n")).not.toContain("paid reply");
    } finally { delete process.env.AI_KILL_SWITCH; }
  });
});

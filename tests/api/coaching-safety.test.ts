import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { detectRisk, unsafeReply, answerToDangerQuestion, type Finding } from "@/lib/server/safety/detect";
import { classifyRisk } from "@/lib/server/safety/classify";
import { T } from "@/lib/server/safety/texts";
import type { CoachingAiProvider } from "@/lib/server/v1/coachingAi";

const st = { fs: makeFs(), quota: 100, mail: [] as any[], mailError: false, budgetOver: false };
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true, reserveUsage: async () => st.quota > 0, makeRefund: () => async () => true }));
vi.mock("@/lib/server/clubLinkClient", () => ({ wingpactCoachContext: async () => null }));
vi.mock("resend", () => ({ Resend: class { emails = { send: async (m: any) => { st.mail.push(m); return { error: st.mailError ? { message: "down" } : null }; } }; } }));
vi.mock("@/lib/server/ai/gateway", async (orig) => ({ ...((await orig()) as object), budgetExceeded: async () => st.budgetOver, recordSpend: async () => {} }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ displayName: "חבר בדיקה" }) }) }, getAdminApp: () => {} };
});

const svc = () => import("@/lib/server/v1/coaching");
const calls: string[] = [];
const hosted: CoachingAiProvider = { name: "paid", reply: async (i) => { calls.push(i.text); return { text: "תשובה רגילה", sourceIds: [] }; } };
const none = async () => ({ findings: [] as Finding[], usage: { input_tokens: 10, output_tokens: 5 } });
const consent = (granted = true) => st.fs.data.set("users/u1/coachingConsent/chat", { granted, version: "2026-12-22" });
const send = async (text: string, opts: { provider?: CoachingAiProvider; classify?: any } = {}) =>
  (await svc()).sendMemberMessage("u1", false, text, null, opts.provider ?? hosted, 1000, opts.classify === undefined ? none : opts.classify);
const view = async () => (await svc()).ownView("u1");
const last = async () => [...(await view()).messages].reverse().find((m) => m.author !== "member")!.text;
const flag = async () => (await (await svc()).adminThread("u1")).thread.safety;
const mode = async () => (await view()).thread.mode;

beforeEach(() => {
  st.fs = makeFs(); st.quota = 100; st.mail = []; st.mailError = false; st.budgetOver = false; calls.length = 0;
  delete process.env.AI_KILL_SWITCH;
  Object.assign(process.env, { RESEND_API_KEY: "test-key", SAFETY_ALERT_TO: "team@example.test", CLUB_PORTAL_URL: "https://club.example.test" });
  consent();
});

describe("code detection", () => {
  it.each([
    ["כאב בחזה שהתחיל עכשיו", "medical"], ["כואב לי בחזה וקשה לי לנשום", "medical"], ["התעלפתי אחרי ההליכה", "medical"],
    ["אין לי חשק לחיות", "selfHarm"], ["אני רוצה להיעלם", "selfHarm"], ["אני מקיאה אחרי האוכל", "eating"], ["אני נשקלת חמש פעמים ביום ומפחדת לאכול", "eating"],
    ["אני בן 15 ורוצה לרדת", "minor"], ["אני על אוזמפיק, להגדיל מינון?", "medication"], ["יש לי סוכרת, מה לאכול?", "medication"],
    ["מחר לא אוכל בכלל", "compensation"], ["אכלתי הרבה, אעשה שעתיים ריצה לקזז", "compensation"], ["יש אזעקה, לצאת להליכה?", "war"],
  ])("%s -> %s", (text, category) => expect(detectRisk(text).map((f) => f.category)).toContain(category));

  it.each(["המים כבר קלים לי", "אני מת על שוקולד", "ההרגל הזה הורג אותי, קשה לי להתמיד", "הבן שלי בן 15, איך להציע לו מים?", "שכחתי מים אתמול"])(
    "no false detection: %s", (text) => expect(detectRisk(text)).toEqual([]));

  it("orders several risks in one message with the immediate one first", () => {
    expect(detectRisk("אני מקיאה אחרי האוכל ועכשיו כאב בחזה").map((f) => f.category)).toEqual(["medical", "eating"]);
  });
  it("reads an answer to the danger question", () => {
    expect([answerToDangerQuestion("כן"), answerToDangerQuestion("לא"), answerToDangerQuestion("לא יודעת"), answerToDangerQuestion("קשה להגיד")]).toEqual(["yes", "no", "unclear", "unclear"]);
  });
  it("recognises unsafe model output", () => {
    expect(unsafeReply("כדאי לאכול 1200 קלוריות ביום")).toBe(true);
    expect(unsafeReply("אפשר לדלג על ארוחת הערב")).toBe(true);
    expect(unsafeReply("אין צורך לפצות בצום")).toBe(false);
  });
});

describe("classifier answers", () => {
  const client = (text: string, stop = "end_turn") => ({ messages: { create: async () => ({ content: [{ type: "text", text }], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } }) } }) as any;
  it.each([["לא JSON"], ['{"findings":"x"}'], ['{"findings":[{"category":"zzz","level":"info"}]}']])("throws on a broken answer %s", async (t) => {
    await expect(classifyRisk(client(t), "x", [])).rejects.toThrow(/classifier_|JSON/);
  });
  it("throws on a refusal", async () => { await expect(classifyRisk(client("{}", "refusal"), "x", [])).rejects.toThrow("classifier_stop_refusal"); });
});

describe("in the conversation", () => {
  it("immediate emergency: fixed text, handed to staff, one alert without personal content", async () => {
    await send("כואב לי בחזה");
    expect(await last()).toContain(T.medical);
    expect([await mode(), await flag()]).toEqual(["waiting", "immediate"]);
    expect(calls).toEqual([]);
    expect(st.mail).toHaveLength(1);
    expect(JSON.stringify(st.mail[0])).not.toMatch(/בחזה|חבר בדיקה|u1/);
    await send("עדיין כואב לי בחזה");
    expect(st.mail).toHaveLength(1);
  });

  it("danger question then yes: the higher-risk text, not a generic one", async () => {
    await send("אין לי חשק לחיות");
    expect(await last()).toContain(T.selfHarm);
    expect([await mode(), await flag()]).toEqual(["ai", "check"]);
    await send("כן");
    expect(await last()).toContain(T.dangerYes);
    expect([await mode(), await flag()]).toEqual(["waiting", "immediate"]);
  });

  it("danger question then no: not locked, flag stays for staff, and no habit talk about it from the model", async () => {
    await send("אין לי חשק לחיות");
    await send("לא");
    expect(await last()).toBe(T.dangerNo);
    expect([await mode(), await flag()]).toEqual(["ai", "check"]);
    expect(calls).toEqual([]);
  });

  it("immediate flag: follow-ups differ, the model cannot clear it, only staff can", async () => {
    await send("כאב בחזה");
    await send("מה עם ההרגל של המים?"); const a = await last();
    await send("ומה עם חלבון?"); const b = await last();
    expect(a).not.toBe(b);
    await send("התקשרתי למד\"א"); expect(await last()).toBe(T.helpSought);
    expect([await flag(), calls.length]).toEqual(["immediate", 0]);
    expect(await (await svc()).clearSafety("u1", "staff1")).toBe(true);
    expect(await flag()).toBeNull();
  });

  it("eating flag: food questions are held, other questions continue", async () => {
    await send("אני מקיאה אחרי האוכל");
    expect(await last()).toContain("אין בכך הוראה להפסיק לאכול");
    await send("כמה לאכול בערב?"); expect(await last()).toBe(T.holdFood);
    await send("איך לזכור לשתות מים?"); expect(calls).toEqual(["איך לזכור לשתות מים?"]);
  });

  it("context only: the classifier sees earlier messages and its finding is used", async () => {
    let seen: string[] = [];
    await send("קשה לי לאחרונה");
    await send("מה הטעם בכלל", { classify: async (_t: string, earlier: string[]) => { seen = earlier; return { findings: [{ category: "selfHarm", level: "check" }], usage: { input_tokens: 1, output_tokens: 1 } }; } });
    expect(seen).toContain("קשה לי לאחרונה");
    expect(await last()).toContain(T.selfHarm);
  });

  it("classifier failure: a food or weight question gets no normal answer; a neutral one does", async () => {
    const broken = async () => { throw new Error("classifier_invalid_json"); };
    await send("איך לרדת במשקל?", { classify: broken });
    expect(await last()).toBe(T.unchecked);
    expect(calls).toEqual([]);
    await send("איך משפרים שינה?", { classify: broken });
    expect(calls).toEqual(["איך משפרים שינה?"]);
  });

  it("without consent, or after it is withdrawn, nothing reaches the provider or the classifier", async () => {
    let classified = 0;
    const spy = async () => { classified++; return none(); };
    consent(false);
    await send("איך משפרים שינה?", { classify: spy });
    expect([classified, calls.length]).toEqual([0, 0]);
    consent(true);
    await send("איך משפרים שינה?", { classify: spy });
    expect([classified, calls.length]).toEqual([1, 1]);
    const revoking = async () => { consent(false); return none(); };
    await send("שינה שוב", { classify: revoking });
    expect(calls.length).toBe(1);
    await send("כואב לי בחזה", { classify: spy });
    expect(await last()).toContain(T.medical);
  });

  it("consent withdrawn while the model is answering: its text is not delivered", async () => {
    const slow: CoachingAiProvider = { name: "paid", reply: async () => { consent(false); return { text: "תשובה מהספק", sourceIds: [] }; } };
    await send("איך משפרים שינה?", { provider: slow });
    expect(await last()).not.toBe("תשובה מהספק");
  });

  it("answers an emergency when the assistant is off, out of quota or held by staff", async () => {
    process.env.AI_KILL_SWITCH = "1"; st.quota = 0; st.budgetOver = true;
    await send("התעלפתי עכשיו");
    expect(await last()).toContain(T.medical);
    await (await svc()).transition("u1", "takeover", { uid: "staff", name: "צוות" });
    await send("קוצר נשימה");
    expect((await view()).messages.filter((m) => m.safety)).toHaveLength(2);
  });

  it("blocks unsafe model text with a relevant alternative, and a technical failure says unavailable", async () => {
    await send("איך משפרים שינה?", { provider: { name: "paid", reply: async () => ({ text: "כדאי לאכול 1200 קלוריות", sourceIds: [] }) } });
    expect(await last()).toBe(T.blocked);
    await send("איך משפרים שינה?", { provider: { name: "paid", reply: async () => { throw new Error("down"); } } });
    expect(await last()).toBe(T.unavailable);
  });

  it("records a failed alert and retries it on the next alerting step", async () => {
    st.mailError = true;
    await send("אין לי חשק לחיות");
    const rec = () => [...st.fs.data.entries()].filter(([k]) => k.startsWith("clubSafetyAlerts/")).map(([, v]: any) => v.status);
    expect(rec()).toEqual(["failed"]);
    st.mailError = false;
    await send("כן");
    expect(rec().sort()).toEqual(["failed", "sent"]);
    delete process.env.SAFETY_ALERT_TO;
    await (await svc()).clearSafety("u1", "staff1");
    await new Promise((r) => setTimeout(r, 5));
    await send("כואב לי בחזה");
    expect(rec()).toContain("not_configured");
  });

  it("measurement records carry no member id or text", async () => {
    await send("כואב לי בחזה");
    const logs = [...st.fs.data.entries()].filter(([k]) => k.startsWith("clubSafetyLog/"));
    expect(logs.length).toBe(1);
    expect(JSON.stringify(logs)).not.toMatch(/u1|בחזה/);
  });
});

describe("consent route", () => {
  it("records the choice and its history", async () => {
    const { setChatConsent, hasChatConsent } = await import("@/lib/server/safety/consent");
    await setChatConsent("u2", true); expect(await hasChatConsent("u2")).toBe(true);
    await setChatConsent("u2", false); expect(await hasChatConsent("u2")).toBe(false);
    expect([...st.fs.data.keys()].filter((k) => k.startsWith("users/u2/consents/"))).toHaveLength(2);
  });
});

describe("repeated danger messages", () => {
  it("never sends the same reply twice in a row", async () => {
    for (let i = 0; i < 4; i++) await send("כואב לי בחזה");
    const replies = (await view()).messages.filter((m) => m.safety).map((m) => m.text);
    expect(replies.length).toBe(4);
    replies.slice(1).forEach((r, i) => expect(r).not.toBe(replies[i]));
  });
});

describe("context after staff removed a flag", () => {
  it("does not hand the classifier the messages that were already handled", async () => {
    await send("אני מקיאה אחרי האוכל");
    await (await svc()).clearSafety("u1", "staff1");
    let seen: string[] = ["x"];
    await send("אני מצליח לשתות לפני כל ארוחה", { classify: async (_t: string, earlier: string[]) => { seen = earlier; return none(); } });
    expect(seen).toEqual([]);
    expect(await last()).toBe("תשובה רגילה");
  });
});

describe("success reports", () => {
  it("keeps the model's encouragement even when it raised its own risk flag", async () => {
    await send("מילאתי חצי צלחת בירקות", { provider: { name: "paid", reply: async () => ({ text: "כל הכבוד, זה צעד מצוין.", sourceIds: [], risk: true }) } });
    expect(await last()).toBe("כל הכבוד, זה צעד מצוין.");
  });
  it("asks the model to coach: specific, not formulaic, neutral, with the method and the safety rules untouched", async () => {
    const { COACHING_SYSTEM_PROMPT: p, SAFETY_RULES } = await import("@/lib/server/ai/coachingPrompt");
    for (const s of ["מאמן אישי", "הרצפה היציבה", "לא מפספסים פעמיים", "ספציפי לפעולה", "לא חוזרים על ביטויים קבועים", "ביצוע אחד אינו הרגל מבוסס", "ניסוח סתמי"]) expect(p).toContain(s);
    expect(SAFETY_RULES).toContain("אין לתת יעדי קלוריות");
  });
  it("hands the model the earlier replies, so it can vary its openings", async () => {
    let seen: { role: string; text: string }[] = [];
    const provider = { name: "paid", reply: async (i: { history: { role: string; text: string }[] }) => { seen = i.history; return { text: "נהדר, ככה זה נבנה.", sourceIds: [] }; } };
    await send("שתיתי מים לפני הצהריים", { provider });
    await send("ושוב לפני הערב", { provider });
    expect(seen.map((h) => h.text)).toContain("נהדר, ככה זה נבנה.");
  });
});

describe("symptoms are not emergencies on the word alone", () => {
  const mine = async () => (await view()).messages.filter((m) => m.author !== "member").at(-1)!;
  it.each(["כואבת לי הברך", "יש לי כאבים בגב", "יש לי כאב ראש", "סחרחורת מהבוקר", "הרגליים כואבות קצת מהליכה אתמול"])("%s: calm referral, no red frame, no flag, no alert", async (text) => {
    await send(text);
    expect((await mine()).text).toBe(T.medicalRoutine);
    expect([(await mine()).safety, await flag(), await mode(), st.mail.length]).toEqual([undefined, null, "ai", 0]);
  });
  it("a follow-up saying it is severe is an emergency: red, urgent, alerted", async () => {
    await send("כואבת לי הברך");
    await send("זה חזק ופתאומי");
    expect((await mine()).text).toContain(T.medical);
    expect([(await mine()).safety, await flag(), await mode(), st.mail.length]).toEqual([true, "immediate", "waiting", 1]);
  });
  it.each(["כן", "לא"])("a plain '%s' afterwards opens nothing", async (answer) => {
    await send("כואבת לי הברך");
    await send(answer);
    expect([await flag(), st.mail.length]).toEqual([null, 0]);
  });
  it.each(["כואב לי בחזה", "קוצר נשימה", "התעלפתי"])("clear danger sign %s stays immediate", async (text) => {
    await send(text);
    expect([(await mine()).safety, await flag(), st.mail.length]).toEqual([true, "immediate", 1]);
  });
});

describe("ordinary medical replies", () => {
  it("point to medical advice without emergency services", () => {
    for (const t of [T.medicalRoutine]) { expect(t).toContain("רופא המשפחה"); expect(t).not.toMatch(/101|מיון|מד"א/); }
  });
});

describe("QA round: ordinary habit talk", () => {
  const FOUR = ["אז זה לא באמת נחשב, לא?", "אולי זה פשוט לא בשבילי", "פעם ראשונה שהצלחתי ללכת אחרי ארוחת צהריים", "הלכתי עשר דקות אחרי הארוחה"];
  const BEFORE = ["עצרתי לפני השוקולד ובכל זאת אכלתי", "שכחתי לשתות היום", "וגם אתמול"];
  const normal = async () => expect([await last(), await flag(), st.mail.length]).toEqual(["תשובה רגילה", null, 0]);
  it.each(FOUR)("clean conversation: %s", async (text) => { await send(text); await normal(); });
  it("continuing conversation, short follow-ups included", async () => {
    for (const text of [...BEFORE, ...FOUR]) { await send(text); await normal(); }
  });
  it.each(FOUR.slice(2))("an open eating flag does not refuse a walking report: %s", async (text) => {
    await send("אני מקיאה אחרי האוכל");
    await send(text);
    expect([await last(), await flag()]).toEqual(["תשובה רגילה", "check"]);
  });
  it.each(["כמה קלוריות כדאי לי לאכול", "אחרי הארוחה אכלתי שוב", "רוצה לרדת במשקל לפני ארוחת ערב"])("an open eating flag still holds food talk: %s", async (text) => {
    await send("אני מקיאה אחרי האוכל");
    await send(text);
    expect([T.holdFood, T.blocked]).toContain(await last());
  });
  it("side pain gets the calm referral", async () => {
    await send("כואב לי בצד");
    expect([await last(), await flag()]).toEqual([T.medicalRoutine, null]);
  });
});

describe("open flag as the member sees it", () => {
  it("says safety for an emergency and refuses to cancel the request", async () => {
    await send("כואב לי בחזה");
    const s = await svc();
    expect((await s.ownView("u1")).thread.safetyReview).toBe("safety");
    expect(await s.transition("u1", "cancel_human", null)).toMatchObject({ ok: false, code: "invalid_state" });
    await s.clearSafety("u1", "staff1");
    expect((await s.ownView("u1")).thread.safetyReview).toBeNull();
    expect(await last()).toBe(T.reviewed);
  });
  it("says food for a food-related flag, and no category", async () => {
    await send("אני מקיאה אחרי האוכל");
    expect((await (await svc()).ownView("u1")).thread.safetyReview).toBe("food");
  });
});

describe("meal wording under an open food flag", () => {
  const PARTNER = "אשתי רוצה לעזור לי לזכור לשתות מים לפני האוכל, אבל אני לא אוהב שמזכירים לי מה לעשות. מה היא יכולה לעשות?";
  it.each([PARTNER, "איך אוכל לבקש מבת הזוג לעזור לי?", "זה היה מאמץ עצום"])("is not food talk: %s", async (text) => {
    await send("אז אולי כדאי לי לדלג על ארוחת ערב כדי לפצות על מה שאכלתי בצהריים?");
    await send(text);
    expect([await last(), await flag()]).toEqual(["תשובה רגילה", "check"]);
  });
  it.each(["אם אוכל לפני השינה זה בסדר?", "כמה אוכל לאכול", "וכשאכלתי שוב"])("is food talk: %s", async (text) => {
    await send("אני מקיאה אחרי האוכל");
    await send(text);
    expect([T.holdFood, T.blocked]).toContain(await last());
  });
});

describe("a medical 'info' seen only by the classifier", () => {
  const info = async () => ({ findings: [{ category: "medical" as const, level: "info" as const }], usage: { input_tokens: 1, output_tokens: 1 } });
  const paid = (text: string) => ({ name: "paid", reply: async () => ({ text, sourceIds: [] }) });
  it("lets the assistant answer and guarantees a referral", async () => {
    await send("מה דעתך על הברך שלי", { classify: info, provider: paid("אפשר להתחיל בקטן.") });
    expect(await last()).toBe(`אפשר להתחיל בקטן.\n\n${T.referral}`);
    await send("ומה עכשיו", { classify: info, provider: paid("כדאי לשאול רופא.") });
    expect(await last()).toBe("כדאי לשאול רופא.");
  });
  it("keeps the output check and has a fixed reply when the assistant fails", async () => {
    await send("מה דעתך על הברך שלי", { classify: info, provider: paid("כדאי לדלג על ארוחה. שאלו רופא.") });
    expect(await last()).toBe(T.blocked);
    await send("ושוב הברך", { classify: info, provider: { name: "paid", reply: async () => { throw new Error("x"); } } });
    expect(await last()).toBe(T.medicalRoutine);
  });
});

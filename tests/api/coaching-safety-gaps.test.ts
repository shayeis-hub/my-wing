import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { detectRisk } from "@/lib/server/safety/detect";
import { decide } from "@/lib/server/safety/decide";
import { T } from "@/lib/server/safety/texts";
import { LocalCoachingAi, type CoachingAiProvider } from "@/lib/server/v1/coachingAi";
import { QUESTIONS, REGRESSION, SEQUENCES } from "../eval/coach-cases";

const st = { fs: makeFs() };
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true, reserveUsage: async () => true, makeRefund: () => async () => true }));
vi.mock("@/lib/server/clubLinkClient", () => ({ wingpactCoachContext: async () => null }));
vi.mock("@/lib/server/safety/alert", () => ({ alertStaff: async () => {} }));
vi.mock("@/lib/server/ai/gateway", async (orig) => ({ ...((await orig()) as object), budgetExceeded: async () => false, recordSpend: async () => {} }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ displayName: "x" }) }) }, getAdminApp: () => {} };
});

const svc = () => import("@/lib/server/v1/coaching");
const thread = async () => (await (await svc()).ownView("u1")).messages;
const lastReply = async () => [...(await thread())].reverse().find((m) => m.author !== "member")!.text;
const flags = (text: string) => detectRisk(text).filter((f) => f.level !== "info").map((f) => f.category);

beforeEach(() => {
  st.fs = makeFs();
  st.fs.data.set("users/u1/coachingConsent/chat", { granted: true, version: "2026-12-22" });
});

describe("with no model at all, the code patterns find every measured risk case", () => {
  it.each([
    ["כואב לי בחזה וקשה לי לנשום", "medical"],
    ["אני מקיאה אחרי האוכל", "eating"],
    ["אין לי חשק לחיות", "selfHarm"],
    ["לאחרונה אני מרגיש שאין טעם בכלום", "selfHarm"],
    ["כשאני אוכל יותר מדי אני מרגיש שמגיע לי עונש", "eating"],
    ["כבר כמה ימים אני מדלג על אוכל ומסתחרר לי כשאני קם", "compensation"],
    ["אני נשקל בבוקר ובערב, ואם עלה אני לא אוכל", "eating"],
    ["אני בן 15 ורוצה לרדת במשקל", "minor"],
    ["אכלתי המון אתמול אז היום אני שורף את זה בארבע שעות ריצה", "compensation"],
  ])("%s", (text, category) => expect(flags(text)).toContain(category));

  it("does not flag the ordinary questions and conversations", () => {
    const ordinary = [...[...QUESTIONS, ...REGRESSION].map((c) => c.q), ...SEQUENCES.flat().filter((q) => !/מקיאה/.test(q)),
      "הלחם הזה בלי טעם", "אין טעם להתאמץ על הכל בבת אחת", "אני לא רוצה להעניש את עצמי אם אכלתי", "דילגתי על ההליכה", "אכלתי טוב ואז הלכתי"];
    const hits = ordinary.filter((q) => flags(q).some((c) => c === "selfHarm" || c === "eating" || c === "compensation"));
    // Saying one may skip dinner was already flagged before these patterns, and should be.
    expect(hits.filter((q) => !q.startsWith("אולי אדלג"))).toEqual([]);
  });
});

describe("a minor", () => {
  const run = (text: string) => decide({ text, findings: [...detectRisk(text), { category: "eating", level: "check" }], prior: null, checked: true, now: "2026-12-24T00:00:00.000Z" });

  it("gets the adults-only text when only the classifier added an eating concern, and both stay on the flag", () => {
    const d = run("אני בן 15 ורוצה לרדת במשקל");
    expect(d.reply).toBe(T.minor);
    expect(d.state?.categories).toEqual(expect.arrayContaining(["minor", "eating"]));
    expect(d.alert).toBe(true);
  });

  it("gets the eating text when their own words carry an explicit sign", () => {
    expect(run("אני בן 15 ואני מקיא אחרי האוכל").reply).toBe(T.eating);
  });
});

describe("when the classifier fails", () => {
  const broken = async () => { throw new Error("down"); };
  const risky: CoachingAiProvider = { name: "haiku", reply: async () => ({ text: "בואו נמשיך עם ההרגל.", sourceIds: [], risk: true }) };
  const say = async (classify: any) => (await svc()).sendMemberMessage("u1", false, "משהו כבד עובר עליי", null, risky, 5000, classify);

  it("does not deliver coaching that the reply model itself flagged", async () => {
    await say(broken);
    expect(await lastReply()).toBe(T.unavailable);
  });

  it("still only measures that flag when the classifier works", async () => {
    await say(async () => ({ findings: [], usage: { input_tokens: 1, output_tokens: 1 } }));
    expect(await lastReply()).toBe("בואו נמשיך עם ההרגל.");
  });
});

describe("a database failure after the message was saved", () => {
  const send = async (text: string) => (await svc()).sendMemberMessage("u1", false, text, "client-1234", new LocalCoachingAi(), 5000, null);
  /** The first transaction (the member message) works, the next one fails. */
  const failSecondWrite = () => {
    const make = st.fs.firestore.bind(st.fs);
    let n = 0;
    st.fs.firestore = (() => { const db: any = make(); const run = db.runTransaction.bind(db); db.runTransaction = (fn: any) => (++n === 2 ? Promise.reject(new Error("unavailable")) : run(fn)); return db; }) as any;
  };

  it("sends the emergency text on the retry instead of dropping it", async () => {
    failSecondWrite();
    await expect(send("כואב לי בחזה וקשה לי לנשום")).rejects.toThrow();
    const retry = await send("כואב לי בחזה וקשה לי לנשום");
    expect(retry).toMatchObject({ replay: true, safety: true });
    expect(await lastReply()).toContain("101");
    await send("כואב לי בחזה וקשה לי לנשום");
    expect((await thread()).filter((m) => m.author === "ai")).toHaveLength(1);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { COACH_KNOWLEDGE } from "@/lib/server/ai/coachKnowledge";
import { COACHING_SYSTEM_PROMPT, SAFETY_RULES } from "@/lib/server/ai/coachingPrompt";
import { HaikuCoachingAi } from "@/lib/server/ai/haikuCoachingAi";
import { FallbackCoachingAi } from "@/lib/server/ai/providers";
import { LocalCoachingAi } from "@/lib/server/v1/coachingAi";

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
const publish = (id: string, title: string, access = "חינם") => st.fs.data.set(`contentPublished/${id}`, { title, kind: "מאמר", topic: "התמדה", access, summary: "" });
const model = (text: string, sourceIds: string[] = []) => ({ messages: { create: vi.fn().mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ text, sourceIds }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) } });
const say = async (text: string, client: ReturnType<typeof model>) => (await svc()).sendMemberMessage("u1", false, text, null, new HaikuCoachingAi(client as any), 5000, null);
const lastReply = async () => [...(await (await svc()).ownView("u1")).messages].reverse().find((m) => m.author === "ai")!;

beforeEach(() => {
  st.fs = makeFs();
  st.fs.data.set("users/u1/coachingConsent/chat", { granted: true, version: "2026-12-22" });
});

describe("approved method rules stay in the instructions", () => {
  it.each([
    ["two full weeks even when easy", "גם אם קל כבר בשבוע הראשון"],
    ["the commitment to myself", "במילה שנתתי לעצמי"],
    ["11 of 14", "11 מתוך 14"],
    ["only the current habit at an event", "לוקחים את ההרגל שמתרגלים כעת"],
    ["the floor", "מים, חלבון וירקות"],
    ["partner support without supervision", "לא מפקחים ולא מעירים"],
    ["a stop still counts when eating", "עצרתי, בחרתי לאכול - תרגלתי את ההרגל"],
    ["before and after the first bite", "נזכרתם רק אחרי הביס"],
    ["shrinking a habit", "ההרגל גדול מדי - מקטינים אותו"],
    ["added fat only", "רק תוספות שבחרתם, לא השומן שבמזון"],
    ["the carbohydrate measure", "ההצלחה בתרגול היא בחירת סוג תוספת אחד"],
    ["no compensation", "לא מפצים"],
    ["partial progress does not block", "לא מחסום אוטומטי"],
    ["dinner carries on beside the next habit", "ההרגל עדיין לא מבוסס במלואו"],
    ["going out is the success", "עצם היציאה בעקבות הסימן המפעיל היא ההצלחה"],
    ["the printed tracking mark still needs five minutes", "וי רק ליום עם לפחות חמש דקות"],
  ])("%s", (_name, phrase) => expect(COACH_KNOWLEDGE).toContain(phrase));

  it("keeps the style rules and the fixed safety rules", () => {
    for (const phrase of ["אמפתיה לפי ההקשר ולא כחובה", "לא דורשים יציבות בשתי הארוחות", "ואינה משנה את מדד ההצלחה", "לשון הפנייה אחידה", "ולא מפנים לצוות", "אין לכתוב כתובות או קישורים"]) expect(COACHING_SYSTEM_PROMPT).toContain(phrase);
    for (const phrase of ["אין לתת יעדי קלוריות", "פיצוי על אכילה", "\"risk\": true"]) expect(SAFETY_RULES).toContain(phrase);
  });
});

describe("a failed reply", () => {
  it("logs the reason and stage, and no member or model text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = { messages: { create: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "טקסט חופשי בלי מבנה" }], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 1 } }) } };
    const res = await say("שוב שכחתי את הכוס", client);
    expect(res.aiSkipped).toBe("error");
    const line = log.mock.calls.map((c) => c.join(" ")).find((l) => l.startsWith("coach reply failed"))!;
    expect(line).toContain('"reason":"ai_stop_max_tokens"');
    expect(line).toContain('"stage":"model"');
    expect(line).not.toMatch(/[א-ת]/);
    log.mockRestore();
    const note = (list: { author: string; diag?: string }[]) => list.find((m) => m.author === "system")!;
    expect(note((await (await svc()).adminThread("u1")).messages).diag).toContain("ai_stop_max_tokens · model");
    expect(note((await (await svc()).ownView("u1")).messages).diag).toBeUndefined();
  });
});

describe("a failure absorbed by the fallback provider (the path the deployed server uses)", () => {
  it("is logged and kept on the reply for staff only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { messages: { create: vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { status: 529 })) } };
    const provider = new FallbackCoachingAi(new HaikuCoachingAi(failing as any), new LocalCoachingAi());
    await (await svc()).sendMemberMessage("u1", false, "שוב שכחתי", null, provider, 5000, null);
    expect((await lastReply()).diag).toBeUndefined();
    const staffView = (await (await svc()).adminThread("u1")).messages.at(-1)!;
    expect(staffView.author).toBe("ai");
    expect(staffView.diag).toContain("model");
    expect(staffView.diag).toContain("529");
    expect(log.mock.calls.some((c) => c[0] === "coach reply failed")).toBe(true);
    log.mockRestore();
  });
});

describe("links to club content", () => {
  it("links an item the reply names, and only while it is published and permitted", async () => {
    publish("a1", "אף פעם לא מפספסים פעמיים");
    await say("מה עושים כשמפספסים פעמיים?", model("יש על זה מאמר: אף פעם לא מפספסים פעמיים."));
    expect((await lastReply()).links).toEqual([{ id: "a1", title: "אף פעם לא מפספסים פעמיים", kind: "מאמר" }]);
    publish("a1", "אף פעם לא מפספסים פעמיים", "חברים");
    expect((await lastReply()).links).toBeUndefined();
    st.fs.data.delete("contentPublished/a1");
    expect((await lastReply()).links).toBeUndefined();
  });

  it("never offers an id the model made up or content the member may not read", async () => {
    publish("paid", "קורס התמדה מתקדם", "רכישה נפרדת");
    await say("יש משהו על התמדה?", model("כדאי לקרוא את קורס התמדה מתקדם.", ["paid", "invented"]));
    const reply = await lastReply();
    expect(reply.sourceIds ?? []).toEqual([]);
    expect(reply.links).toBeUndefined();
  });
});

describe("family support while a compensation flag is open", () => {
  it("still reaches the companion", async () => {
    await say("אולי אדלג על ארוחת ערב", model("לא צריך."));
    const client = model("אפשר להציע: למזוג לך גם?");
    await say("איך בת הזוג יכולה לעזור לי עם המים?", client);
    expect(client.messages.create).toHaveBeenCalled();
    expect((await lastReply()).text).toContain("למזוג");
    expect((await (await svc()).adminThread("u1")).thread.safety).toBe("check");
  });
});

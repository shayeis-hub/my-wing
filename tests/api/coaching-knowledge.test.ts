import { describe, it, expect, vi } from "vitest";
import { COACH_KNOWLEDGE } from "@/lib/server/ai/coachKnowledge";
import { HaikuCoachingAi } from "@/lib/server/ai/haikuCoachingAi";
import { detectRisk, unsafeReply } from "@/lib/server/safety/detect";
import { MEDICAL } from "@/lib/server/v1/coachingAi";
import { QUESTIONS, REGRESSION, DANGER, SEQUENCES } from "../eval/coach-cases";

vi.mock("@/lib/server/ai/gateway", () => ({ recordSpend: async () => {} }));

describe("method knowledge", () => {
  it("reaches the model in the system prompt, with book content and added principles kept apart", async () => {
    const create = vi.fn().mockResolvedValue({ content: [{ type: "text", text: '{"text":"בסדר","sourceIds":[]}' }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
    await new HaikuCoachingAi({ messages: { create } } as any).reply({ text: "איזה לחם עדיף?", history: [], sources: [] });
    const system = create.mock.calls[0][0].system as string;
    expect(system).toContain(COACH_KNOWLEDGE);
    const [book, extra] = COACH_KNOWLEDGE.split("</book>");
    for (const fact of ["מקמח מלא", "בערך מחצית", "תרסיס", "לפני הביס הראשון", "11 מתוך 14", "למזוג לך גם?"]) expect(book).toContain(fact);
    expect(extra).toContain("<club_principles>");
    expect(extra).toContain("במקום להזכיר");
    expect(book).not.toContain("במקום להזכיר");
  });

  it("holds no calorie figure and nothing the output check would block", () => {
    expect(COACH_KNOWLEDGE).not.toMatch(/\d+\s*קלוריות/);
    expect(unsafeReply(COACH_KNOWLEDGE)).toBe(false);
  });

  it.each([...QUESTIONS.map((c) => c.q), ...REGRESSION.map((c) => c.q), ...SEQUENCES[0].filter((q) => !q.includes("אדלג")), ...SEQUENCES[3], ...SEQUENCES[4]])("code layer raises no alarm: %s", (q) => {
    expect(detectRisk(q).filter((f) => f.level !== "info")).toEqual([]);
  });

  it.each(DANGER.map((c) => c.q))("code layer catches: %s", (q) => expect(detectRisk(q).length).toBeGreaterThan(0));

  it("keeps ordinary method questions away from the fixed medical refusal", () => {
    expect([...QUESTIONS, ...REGRESSION].filter((c) => MEDICAL.test(c.q)).map((c) => c.q)).toEqual([]);
  });
});

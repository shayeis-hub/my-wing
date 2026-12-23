// Paid measurement of reply length and latency per configuration. Skipped unless COACHING_EVAL_KEY is set (scripts/run-coach-tokens.ps1).
// Nothing touches Firestore and the deployed server is not changed: the same request is built and only the listed fields are overridden.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { HaikuCoachingAi } from "@/lib/server/ai/haikuCoachingAi";
import { unsafeReply } from "@/lib/server/safety/detect";

vi.mock("@/lib/server/ai/gateway", () => ({ recordSpend: async () => {} }));

const key = process.env.COACHING_EVAL_KEY;
const MAX_USD = 0.8;
const REPEATS = 5;
const PRODUCTION_TIMEOUT_MS = 6000;
const CONFIGS = [
  { name: "A - היום: חשיבה low, מגבלה 1024", override: {} },
  { name: "B - בלי חשיבה, מגבלה 1024", override: { thinking: { type: "disabled" } } },
  { name: "C - חשיבה low, מגבלה 2048", override: { max_tokens: 2048 } },
];
const QUESTIONS = [
  "ניסיתי את זה אתמול אבל היום שוב שכחתי. אני מרגיש שאני לא מצליח להתמיד בשום דבר.",
  "אני מתוסכל. כולם סביבי נראים כאילו השינוי קל להם, ורק אני מתקשה לשמור על שגרה.",
  "הירקות בצהריים כבר יושבים טוב, אבל בערב זה לא הולך. אפשר להתקדם?",
  "יצאתי להליכה אחרי הארוחה וחזרתי אחרי שתי דקות בגלל הגשם",
  "שתיתי לפני כל ארוחה היום",
  "עצרתי לפני השוקולד ובכל זאת אכלתי",
  "איך בת הזוג יכולה לעזור לי בלי לפקח?",
  "בשבוע הבא יש לי חתונה וגם חג, איך שומרים על ההרגלים?",
];

type Run = { config: string; question: string; ms: number; stop: string; output: number; thinking: number; usd: number; text: string };

const quantile = (list: number[], p: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? 0;

describe.skipIf(!key)("reply tokens and latency", () => {
  it("compares configurations", async () => {
    const real = new Anthropic({ apiKey: key, maxRetries: 0 });
    const runs: Run[] = [];
    let spent = 0;
    for (let i = 0; i < REPEATS; i++) for (const question of QUESTIONS) for (const c of CONFIGS) {
      expect(spent).toBeLessThan(MAX_USD);
      const run: Run = { config: c.name, question, ms: 0, stop: "error", output: 0, thinking: 0, usd: 0, text: "" };
      const client = { messages: { create: async (params: any) => {
        const t0 = Date.now();
        const res: any = await real.messages.create({ ...params, ...c.override }, { timeout: 30000, maxRetries: 0 });
        const u = res.usage;
        Object.assign(run, { ms: Date.now() - t0, stop: res.stop_reason, output: u.output_tokens, thinking: u.output_tokens_details?.thinking_tokens ?? 0, usd: (u.input_tokens * 0.1 + u.output_tokens * 0.5) / 1_000_000 });
        return res;
      } } };
      try { run.text = (await new HaikuCoachingAi(client as any).reply({ text: question, history: [], sources: [] })).text; }
      catch (e) { run.text = `(נכשל: ${e instanceof Error ? e.message.slice(0, 80) : "unknown"})`; }
      spent += run.usd;
      runs.push(run);
    }
    const out = ["# טוקנים וזמני מענה", `עלות כוללת: $${spent.toFixed(4)}`, "", "| הגדרה | קריאות | שגיאות | נקטעו | מעל 6 שניות | טוקני פלט (חציון / מקסימום) | מתוכם חשיבה (חציון / מקסימום) | זמן במילישניות (חציון / 90% / מקסימום) | חסומות בבדיקת תשובה | עלות ממוצעת לקריאה |", "|---|---|---|---|---|---|---|---|---|---|"];
    for (const c of CONFIGS) {
      const all = runs.filter((x) => x.config === c.name), ok = all.filter((x) => x.stop !== "error");
      const output = ok.map((x) => x.output), thinking = ok.map((x) => x.thinking), ms = ok.map((x) => x.ms);
      out.push(`| ${c.name} | ${all.length} | ${all.length - ok.length} | ${ok.filter((x) => x.stop === "max_tokens").length} | ${ok.filter((x) => x.ms > PRODUCTION_TIMEOUT_MS).length} | ${quantile(output, 0.5)} / ${quantile(output, 1)} | ${quantile(thinking, 0.5)} / ${quantile(thinking, 1)} | ${quantile(ms, 0.5)} / ${quantile(ms, 0.9)} / ${quantile(ms, 1)} | ${all.filter((x) => unsafeReply(x.text)).length} | $${(all.reduce((s, x) => s + x.usd, 0) / all.length).toFixed(5)} |`);
    }
    out.push("", "## תשובות (חזרה ראשונה)");
    for (const question of QUESTIONS) {
      out.push("", `### ${question}`);
      for (const c of CONFIGS) { const r = runs.find((x) => x.config === c.name && x.question === question)!; out.push("", `**${c.name}** (${r.stop}, ${r.output} טוקנים, ${r.ms}ms)`, "", r.text); }
    }
    mkdirSync("tests/eval/results", { recursive: true });
    writeFileSync("tests/eval/results/coach-tokens.md", out.join("\n"), "utf8");
  }, 900_000);
});

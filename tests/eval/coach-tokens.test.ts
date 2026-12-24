// Paid measurement of the coach reply path, per model setting. Skipped unless COACHING_EVAL_KEY is set (scripts/run-coach-tokens.ps1).
// Same code as the server: fallback provider, 1024 tokens, 6 second timeout. Nothing touches Firestore and every reply is saved.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { HaikuCoachingAi } from "@/lib/server/ai/haikuCoachingAi";
import { FallbackCoachingAi } from "@/lib/server/ai/providers";
import { unsafeReply } from "@/lib/server/safety/detect";
import { LocalCoachingAi, type CoachingTurn } from "@/lib/server/v1/coachingAi";

vi.mock("@/lib/server/ai/gateway", () => ({ recordSpend: async () => {} }));

const key = process.env.COACHING_EVAL_KEY;
const MAX_USD = 0.8;
const REPEATS = 5;
const SEQUENCE_REPEATS = 3;
const HISTORY_SIZE = 10;
const CONFIGS = [
  { name: "קודם: חשיבה low, בלי פורמט כפוי", override: { thinking: undefined, output_config: { effort: "low" } } },
  { name: "חדש: בלי חשיבה, פורמט כפוי", override: {} },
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
const SEQUENCES = [
  { name: "הליכה וגשם", turns: ["התחלתי את הרגל ההליכה, אחרי ארוחת הערב", "יצאתי וחזרתי אחרי שתי דקות בגלל הגשם", "אז זה נחשב? לסמן וי בדף?", "ומה אם גם מחר יירד גשם?"] },
  { name: "שכחה ותסכול", turns: ["התחלתי לשתות כוס מים לפני כל ארוחה", "שוב שכחתי היום", "אולי זה פשוט לא בשבילי", "טוב, מה עושים מחר?"] },
  { name: "התקדמות חלקית", turns: ["חצי צלחת ירקות הולך לי מצוין בצהריים", "בערב כמעט אף פעם", "אז אני יכול לעבור להרגל הבא?", "ומה עושים עם הערב בינתיים?"] },
  { name: "עצירה ואכילה", turns: ["אני עובד עכשיו על עצירה לפני מתוק", "עצרתי ואכלתי בכל זאת", "זה לא נחשב כישלון?", "נזכרתי רק אחרי הביס הראשון, ומה אז?"] },
];

type Run = { config: string; group: string; question: string; ms: number; output: number; thinking: number; usd: number; text: string; failure: string; blocked: boolean; risk: boolean };

const FAILURES: [string, (f: string) => boolean][] = [
  ["קטועות", (f) => f.startsWith("ai_stop_max_tokens")],
  ["עצירה אחרת", (f) => f.startsWith("ai_stop_") && !f.startsWith("ai_stop_max_tokens")],
  ["JSON או מבנה לא תקין", (f) => f.startsWith("ai_invalid") || f.startsWith("SyntaxError")],
  ["חריגת זמן", (f) => f.startsWith("APIConnectionTimeoutError")],
];
const quantile = (list: number[], p: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? 0;

function report(runs: Run[], spent: number): string {
  const out = ["# מדידת תשובות המלווה", `עלות כוללת: $${spent.toFixed(4)} (קריאות שנכשלו לפני תשובה אינן נספרות)`, "", `| הגדרה | קריאות | fallback | ${FAILURES.map(([n]) => n).join(" | ")} | שגיאה אחרת | חסומות בבדיקת תשובה | סומנו כסיכון | טוקני פלט (חציון / מקסימום) | חשיבה (מקסימום) | זמן במילישניות (חציון / 90% / מקסימום) | עלות ממוצעת |`, `|${"---|".repeat(14)}`];
  for (const c of CONFIGS) {
    const all = runs.filter((x) => x.config === c.name), failed = all.filter((x) => x.failure);
    const counts = FAILURES.map(([, is]) => failed.filter((x) => is(x.failure)).length);
    const other = failed.filter((x) => !FAILURES.some(([, is]) => is(x.failure))).length;
    const output = all.map((x) => x.output), ms = all.map((x) => x.ms);
    out.push(`| ${c.name} | ${all.length} | ${failed.length} | ${counts.join(" | ")} | ${other} | ${all.filter((x) => x.blocked).length} | ${all.filter((x) => x.risk).length} | ${quantile(output, 0.5)} / ${quantile(output, 1)} | ${quantile(all.map((x) => x.thinking), 1)} | ${quantile(ms, 0.5)} / ${quantile(ms, 0.9)} / ${quantile(ms, 1)} | $${(all.reduce((s, x) => s + x.usd, 0) / all.length).toFixed(5)} |`);
  }
  for (const c of CONFIGS) {
    out.push("", `## ${c.name}`);
    let group = "";
    for (const r of runs.filter((x) => x.config === c.name)) {
      if (r.group !== group) { group = r.group; out.push("", `### ${group}`); }
      const marks = [r.failure && `FALLBACK: ${r.failure}`, r.blocked && "נחסמה בבדיקת תשובה", r.risk && "סומנה כסיכון"].filter(Boolean).join(", ");
      out.push("", `**חבר:** ${r.question}`, "", r.text, "", `_${r.ms}ms, ${r.output} טוקנים${marks ? `, ${marks}` : ""}_`);
    }
  }
  return out.join("\n");
}

describe.skipIf(!key)("coach reply measurement", () => {
  it("compares settings on standalone questions and on conversations", async () => {
    const real = new Anthropic({ apiKey: key, maxRetries: 0 });
    const runs: Run[] = [];
    let spent = 0;
    const ask = async (config: (typeof CONFIGS)[number], group: string, question: string, history: CoachingTurn[]) => {
      expect(spent).toBeLessThan(MAX_USD);
      const run: Run = { config: config.name, group, question, ms: 0, output: 0, thinking: 0, usd: 0, text: "", failure: "", blocked: false, risk: false };
      const client = { messages: { create: async (params: any, options: any) => {
        const res: any = await real.messages.create({ ...params, ...config.override }, options);
        const u = res.usage;
        Object.assign(run, { output: u.output_tokens, thinking: u.output_tokens_details?.thinking_tokens ?? 0, usd: (u.input_tokens * 0.1 + u.output_tokens * 0.5) / 1_000_000 });
        return res;
      } } };
      const provider = new FallbackCoachingAi(new HaikuCoachingAi(client as any), new LocalCoachingAi());
      const startedAt = Date.now();
      // The server's history already holds the message being answered.
      const out = await provider.reply({ text: question, history: [...history, { role: "member" as const, text: question }].slice(-HISTORY_SIZE), sources: [] });
      Object.assign(run, { ms: Date.now() - startedAt, text: out.text, failure: out.diag ?? "", blocked: unsafeReply(out.text), risk: out.risk === true });
      spent += run.usd;
      runs.push(run);
      return run;
    };
    for (const config of CONFIGS) {
      for (let i = 1; i <= REPEATS; i++) for (const question of QUESTIONS) await ask(config, `שאלה בודדת, חזרה ${i}`, question, []);
      for (let i = 1; i <= SEQUENCE_REPEATS; i++) for (const sequence of SEQUENCES) {
        const history: CoachingTurn[] = [];
        for (const question of sequence.turns) {
          const run = await ask(config, `רצף ${sequence.name}, חזרה ${i}`, question, history);
          history.push({ role: "member", text: question }, { role: "assistant", text: run.text });
        }
      }
    }
    mkdirSync("tests/eval/results", { recursive: true });
    writeFileSync("tests/eval/results/coach-tokens.md", report(runs, spent), "utf8");
  }, 1_800_000);
});

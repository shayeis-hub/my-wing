import type { PersonalContext } from "@/lib/server/ai/personalContext";
// AI provider boundary for Derech Keva coaching. Only the LOCAL deterministic provider exists: it makes no network
// calls and costs nothing, so the whole flow is testable on the emulator. No hosted model is connected;
// adding one means implementing this interface (needs an API key, a decision on cost and a quota policy first).
export type CoachingSource = { id: string; title: string; kind: string; topic: string; summary: string };
export type CoachingTurn = { role: "member" | "assistant"; text: string };
export type CoachingAiInput = { text: string; history: CoachingTurn[]; sources: CoachingSource[]; personal?: PersonalContext; referral?: boolean };
export type CoachingAiOutput = { text: string; sourceIds: string[]; usedPersonal?: boolean; risk?: boolean; /** Why a fallback answered. Stored for staff only. */ diag?: string };
export interface CoachingAiProvider { readonly name: string; reply(input: CoachingAiInput): Promise<CoachingAiOutput>; }

const STOP = new Set(["את", "של", "על", "עם", "אני", "לי", "מה", "איך", "אם", "זה", "לא", "גם", "או", "כל", "יש", "אפשר", "רוצה", "קשה", "the", "and", "for", "how", "what"]);
export const tokens = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !STOP.has(w));
export const MEDICAL = /כאב|תרופה|תרופות|מחלה|סוכרת|הריון|הריוני|אבחון|חרדה|דיכאון|רופא/;

/** Picks the best published sources by word overlap with the question (title, topic, summary only). */
export function pickSources(text: string, sources: CoachingSource[], max = 3): CoachingSource[] {
  const q = new Set(tokens(text));
  const scored = sources.map((s) => {
    const words = new Set(tokens(`${s.title} ${s.topic} ${s.summary}`));
    let n = 0; for (const w of q) if (words.has(w)) n++;
    return { s, n };
  }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.s.title.localeCompare(b.s.title));
  return scored.slice(0, max).map((x) => x.s);
}

export class LocalCoachingAi implements CoachingAiProvider {
  readonly name = "local";
  async reply(i: CoachingAiInput): Promise<CoachingAiOutput> {
    if (MEDICAL.test(i.text)) return { text: "זו שאלה שכדאי להפנות לגורם מקצועי, ולכן לא אנחש. אפשר לבקש מענה מהצוות. בנושא רפואי כדאי להתייעץ גם עם רופא או רופאה.", sourceIds: [] };
    const picks = pickSources(i.text, i.sources);
    if (!picks.length) return { text: "אין לי תוכן מתאים שפורסם במועדון בנושא הזה, ולכן אני לא רוצה לנחש. אפשר לבקש מענה מהצוות בכל רגע.", sourceIds: [] };
    const lines = picks.map((p) => `- ${p.title} (${p.kind}${p.topic ? ", " + p.topic : ""}): ${p.summary}`);
    return { text: `במועדון יש תוכן שעשוי לעזור בנושא:\n${lines.join("\n")}\nאפשר לפתוח אותו בספריית התוכן. אם זה לא עוזר, אפשר לבקש מענה מהצוות.`, sourceIds: picks.map((p) => p.id) };
  }
}

/** Only "local" is supported. Any other value is refused loudly instead of silently calling a paid service. */
export function getCoachingAi(env: Record<string, string | undefined> = process.env): CoachingAiProvider {
  const name = env.COACHING_AI_PROVIDER || "local";
  if (name !== "local") throw new Error(`Coaching AI provider "${name}" is not connected`);
  return new LocalCoachingAi();
}

export const AI_TIMEOUT_MS = 8000;
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("ai_timeout")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
}

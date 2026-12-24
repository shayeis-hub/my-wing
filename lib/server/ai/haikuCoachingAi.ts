import type Anthropic from "@anthropic-ai/sdk";
import { textOf } from "@/lib/ai/responseText";
import { recordSpend } from "@/lib/server/ai/gateway";
import { buildCoachingUserContent, COACHING_SYSTEM_PROMPT, SAFETY_RULES } from "@/lib/server/ai/coachingPrompt";
import { COACH_KNOWLEDGE } from "@/lib/server/ai/coachKnowledge";
import { LocalCoachingAi, MEDICAL, pickSources, type CoachingAiInput, type CoachingAiOutput, type CoachingAiProvider } from "@/lib/server/v1/coachingAi";

const MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 1024;
const CALL_TIMEOUT_MS = 6000;
const MAX_SOURCES = 6;
const MAX_REPLY_CHARS = 1200;
const MIN_TITLE_MATCH = 10;
const MAX_LINKS = 3;
const PRICE_PER_MTOK = { input: 0.1, output: 0.5 };
const REPLY_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" }, sourceIds: { type: "array", items: { type: "string" } }, usedPersonal: { type: "boolean" }, risk: { type: "boolean" } },
  required: ["text", "sourceIds", "usedPersonal", "risk"],
  additionalProperties: false,
} as const;
// Thinking shares the token and time budget with the reply, and long thinking cut replies off.
const REPLY_FORMAT = { thinking: { type: "disabled" }, output_config: { effort: "low", format: { type: "json_schema", schema: REPLY_SCHEMA } } } as const;

/** The API enforces the schema; this rejects anything that still is not a usable reply. */
function parseReply(raw: string): { text: string; sourceIds: string[]; usedPersonal: boolean; risk: boolean } {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("ai_invalid_json");
  const parsed = JSON.parse(match[0]) as Record<string, unknown>;
  const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
  if (!text || text.length > MAX_REPLY_CHARS) throw new Error("ai_invalid_text");
  const { sourceIds = [], usedPersonal = false, risk = false } = parsed;
  if (!Array.isArray(sourceIds) || typeof usedPersonal !== "boolean" || typeof risk !== "boolean") throw new Error("ai_invalid_shape");
  return { text, sourceIds: sourceIds.filter((x): x is string => typeof x === "string"), usedPersonal, risk };
}

type Client = Pick<Anthropic, "messages">;

const costUsd = (u: { input_tokens: number; output_tokens: number }) => (u.input_tokens * PRICE_PER_MTOK.input + u.output_tokens * PRICE_PER_MTOK.output) / 1_000_000;

/** Answers from published club content with a hosted model. Medical questions never reach the model. With no word match the model still answers: a small library is passed whole, the member summary is not sent, and the prompt allows a warm or general reply. */
export class HaikuCoachingAi implements CoachingAiProvider {
  readonly name = "haiku";

  constructor(
    private readonly client: Client,
    private readonly local: CoachingAiProvider = new LocalCoachingAi(),
    private readonly record: (usd: number) => Promise<void> = (usd) => recordSpend(usd),
  ) {}

  async reply(input: CoachingAiInput): Promise<CoachingAiOutput> {
    if (MEDICAL.test(input.text)) return this.local.reply(input);
    const matched = pickSources(input.text, input.sources, MAX_SOURCES);
    const picks = matched.length > 0 || input.sources.length > MAX_SOURCES ? matched : input.sources;
    const sent = matched.length > 0 ? input : { ...input, personal: undefined };

    const response = await this.client.messages.create(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        ...REPLY_FORMAT,
        system: `${SAFETY_RULES}\n\n${COACHING_SYSTEM_PROMPT}\n\n${COACH_KNOWLEDGE}`,
        messages: [{ role: "user", content: buildCoachingUserContent(sent, picks) }],
      },
      { timeout: CALL_TIMEOUT_MS, maxRetries: 0 },
    );
    await this.record(costUsd(response.usage)).catch(() => undefined);
    if (response.stop_reason !== "end_turn") throw new Error(`ai_stop_${response.stop_reason}`);

    const parsed = parseReply(textOf(response.content));
    const { text } = parsed;
    const allowed = new Set(picks.map((p) => p.id));
    // A link belongs to this answer only: an id carried over from earlier turns matches neither the question nor the text.
    const current = new Set(matched.map((s) => s.id));
    const ids = parsed.sourceIds.filter((x) => allowed.has(x) && current.has(x));
    // An item named in the reply is linked even if the model left out its id; input.sources holds only published, permitted items.
    const named = input.sources.filter((s) => s.title.length >= MIN_TITLE_MATCH && text.includes(s.title)).map((s) => s.id);
    return { text, sourceIds: [...new Set([...ids, ...named])].slice(0, MAX_LINKS), ...(sent.personal && parsed.usedPersonal ? { usedPersonal: true } : {}), ...(parsed.risk ? { risk: true } : {}) };
  }
}

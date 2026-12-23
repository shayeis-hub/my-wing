import Anthropic from "@anthropic-ai/sdk";
import { logReplyFailure } from "@/lib/server/ai/replyFailure";
import { HaikuCoachingAi } from "@/lib/server/ai/haikuCoachingAi";
import { T } from "@/lib/server/safety/texts";
import { getCoachingAi, LocalCoachingAi, type CoachingAiInput, type CoachingAiOutput, type CoachingAiProvider } from "@/lib/server/v1/coachingAi";

type Env = Record<string, string | undefined>;

/** Runs the primary provider and answers with the fallback when it throws, so a model problem never leaves the member without a reply. */
export class FallbackCoachingAi implements CoachingAiProvider {
  readonly name: string;

  constructor(private readonly primary: CoachingAiProvider, private readonly fallback: CoachingAiProvider) {
    this.name = primary.name;
  }

  async reply(input: CoachingAiInput): Promise<CoachingAiOutput> {
    const startedAt = Date.now();
    try {
      return await this.primary.reply(input);
    } catch (e) {
      const diag = logReplyFailure(e, "model", Date.now() - startedAt);
      // A technical failure: published content if it matches, otherwise say the assistant is unavailable (never "no content").
      const out = await this.fallback.reply(input);
      return out.sourceIds.length ? { ...out, diag } : { text: T.unavailable, sourceIds: [], diag };
    }
  }
}

const isStaging = (env: Env) => (env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "").includes("staging");

/** "haiku" connects the hosted model, only on a staging project (or with an explicit override) and only when its own key is set. Anything else stays local. */
export function chooseCoachingAi(env: Env = process.env): CoachingAiProvider {
  if ((env.COACHING_AI_PROVIDER ?? "local") !== "haiku") return getCoachingAi(env);
  const apiKey = env.COACHING_AI_API_KEY;
  if (!apiKey || (!isStaging(env) && env.COACHING_AI_ALLOW_PRODUCTION !== "1")) return new LocalCoachingAi();
  const local = new LocalCoachingAi();
  return new FallbackCoachingAi(new HaikuCoachingAi(new Anthropic({ apiKey, maxRetries: 0 }), local), local);
}

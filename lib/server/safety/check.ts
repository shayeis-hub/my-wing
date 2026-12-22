import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "crypto";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { budgetExceeded, isKilled, recordSpend } from "@/lib/server/ai/gateway";
import { classifyRisk, type ClassifierResult } from "@/lib/server/safety/classify";
import { detectRisk, sortFindings, type Finding } from "@/lib/server/safety/detect";

export type Classify = (text: string, earlier: string[]) => Promise<ClassifierResult>;
export type RiskCheck = { findings: Finding[]; /** The classifier alone saw an ordinary medical question: the assistant answers it and must refer. */ referral: boolean; checked: boolean; layer: "code" | "context" | "both" | "none"; failure: string | null; costUsd: number };

export function defaultClassifier(env: Record<string, string | undefined> = process.env): Classify | null {
  const apiKey = env.COACHING_AI_API_KEY;
  if (env.COACHING_AI_PROVIDER !== "haiku" || !apiKey) return null;
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  return (text, earlier) => classifyRisk(client, text, earlier);
}

/** Code patterns always run. The contextual classifier runs only with consent, the switch on and budget left. */
export async function checkRisk(text: string, earlier: string[], classify: Classify | null, consent: boolean): Promise<RiskCheck> {
  const code = detectRisk(text);
  const off = !classify ? "no_classifier" : !consent ? "no_consent" : isKilled() ? "killed" : (await budgetExceeded()) ? "budget" : null;
  let context: Finding[] = [], failure: string | null = off, costUsd = 0;
  if (!off) {
    try {
      const r = await classify!(text, earlier);
      context = r.findings;
      costUsd = (r.usage.input_tokens * 0.1 + r.usage.output_tokens * 0.5) / 1_000_000;
      await recordSpend(costUsd).catch(() => undefined);
    } catch (e) {
      failure = e instanceof Error && e.message.startsWith("classifier_") ? e.message : "classifier_error";
    }
  }
  // "No consent" and "no classifier" mean nothing leaves the server, so the local assistant may still answer.
  const checked = failure === null || failure === "no_consent" || failure === "no_classifier";
  const layer = code.length && context.length ? "both" : code.length ? "code" : context.length ? "context" : "none";
  const soft = (f: Finding) => f.level === "info" && (f.category === "medical" || f.category === "medication");
  const referral = context.some((f) => soft(f) && !code.some((c) => c.category === f.category));
  return { findings: sortFindings([...code, ...context.filter((f) => !soft(f))]), referral, checked, layer, failure, costUsd };
}

/** Measurement only: no member id and no message text. */
export async function logSafety(entry: Record<string, unknown>): Promise<void> {
  try {
    getAdminApp();
    await admin.firestore().doc(`clubSafetyLog/${randomUUID()}`).set({ ...entry, at: new Date().toISOString() });
  } catch { /* measurement must never affect the reply */ }
}

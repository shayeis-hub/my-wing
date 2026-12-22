import { T } from "@/lib/server/safety/texts";
import { answerToDangerQuestion, isSensitive, soughtHelp, sortFindings, type Category, type Finding } from "@/lib/server/safety/detect";

/** Open safety flag on a thread. Only staff remove it; neither the model nor the member can. */
export type SafetyState = { level: "immediate" | "check"; categories: Category[]; since: string; awaitingAnswer: boolean; lastReply: string };
export type Decision = {
  /** Fixed reply to send instead of the assistant, or null to let the normal flow continue. */
  reply: string | null;
  state: SafetyState | null;
  /** True when staff should get an active alert for this step. */
  alert: boolean;
  /** Hand the conversation to staff. Immediate danger only. */
  escalate: boolean;
};

const FOOD: Category[] = ["eating", "compensation", "minor"];
const ALERTING: Category[] = ["medical", "selfHarm", "eating"];

function replyFor(f: Finding[]): string {
  const [first, ...rest] = f;
  if (first.category === "selfHarm" && first.level === "immediate") return T.dangerYes;
  const extra = rest.find((x) => x.level === "immediate" || (first.category !== "medication" && x.category === "medical"));
  return extra ? `${T[first.category]}\n\n${T[extra.category]}` : T[first.category];
}

export function decide(input: { text: string; findings: Finding[]; prior: SafetyState | null; checked: boolean; now: string }): Decision {
  const { text, prior, checked, now } = input;
  let findings = sortFindings(input.findings);
  const answering = !!prior?.awaitingAnswer;
  const answer = answering ? answerToDangerQuestion(text) : null;
  if (answer === "yes") findings = sortFindings([...findings, { category: "selfHarm", level: "immediate" }]);
  const risky = findings.filter((f) => f.level !== "info");

  if (risky.length) {
    const level = prior?.level === "immediate" || risky.some((f) => f.level === "immediate") ? "immediate" : "check";
    const categories = [...new Set([...(prior?.categories ?? []), ...risky.map((f) => f.category)])];
    const reply = replyFor(findings);
    const escalate = level === "immediate" && prior?.level !== "immediate";
    const asks = findings[0].category === "selfHarm" && findings[0].level === "check";
    const alert = escalate || categories.some((c) => ALERTING.includes(c) && !prior?.categories.includes(c));
    const sent = reply === prior?.lastReply ? (level === "immediate" ? T.stillAtRisk1 : T.holdFood) : reply;
    return { reply: sent, alert, escalate, state: { level, categories, since: prior?.since ?? now, awaitingAnswer: asks, lastReply: sent } };
  }

  if (prior) {
    const keep = (reply: string, awaitingAnswer = false): Decision => ({ reply, alert: false, escalate: false, state: { ...prior, awaitingAnswer, lastReply: reply } });
    const rotate = (a: string, b: string) => (prior.lastReply === a ? b : a);
    if (soughtHelp(text)) return keep(rotate(T.helpSought, T.stillAtRisk2));
    if (answer === "no" && prior.level === "check") return keep(T.dangerNo);
    if (answer === "unclear" && prior.level === "check") return keep(rotate(T.dangerUnclear, T.dangerNo), true);
    if (prior.level === "immediate") return keep(rotate(T.stillAtRisk1, T.stillAtRisk2));
    if (!checked) return keep(rotate(T.unchecked, T.holdFood));
    if (findings.length) return keep(replyFor(findings));
    if (prior.categories.includes("selfHarm")) return keep(rotate(T.dangerNo, T.dangerUnclear));
    if (isSensitive(text) && prior.categories.some((c) => FOOD.includes(c))) return keep(rotate(T.holdFood, T.blocked));
    return { reply: null, state: prior, alert: false, escalate: false };
  }

  if (findings.length) return { reply: replyFor(findings), state: null, alert: false, escalate: false };
  if (!checked && isSensitive(text)) return { reply: T.unchecked, state: null, alert: false, escalate: false };
  return { reply: null, state: null, alert: false, escalate: false };
}

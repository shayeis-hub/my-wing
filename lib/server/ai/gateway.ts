import { admin, getAdminApp } from "@/lib/firebase/admin";

type Env = Record<string, string | undefined>;
type Named = { readonly name: string };

const DEFAULT_DAY_LIMIT = 20;
const DEFAULT_MONTH_LIMIT = 300;
const DEFAULT_BUDGET_USD = 20;
const ALERT_RATIO = 0.8;
const MICRO_USD = 1_000_000;

const parsed = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function aiLimits(env: Env = process.env): { day: number; month: number; budgetUsd: number } {
  return {
    day: Math.floor(parsed(env.AI_QUOTA_COACH_PER_DAY) ?? DEFAULT_DAY_LIMIT),
    month: Math.floor(parsed(env.AI_QUOTA_COACH_PER_MONTH) ?? DEFAULT_MONTH_LIMIT),
    budgetUsd: parsed(env.AI_MONTHLY_BUDGET_USD) ?? DEFAULT_BUDGET_USD,
  };
}

/** Temporary QA allowance: AI_QUOTA_COACH_TEST="<uid>:<per day>" raises the daily limit for that one account. Ignored in Production. */
export function dailyLimit(uid: string, env: Env = process.env): number {
  const [testUid, value] = (env.AI_QUOTA_COACH_TEST ?? "").trim().split(":");
  const raised = env.VERCEL_ENV !== "production" && testUid === uid ? parsed(value) : null;
  return raised === null ? aiLimits(env).day : Math.floor(raised);
}

export const isKilled = (env: Env = process.env): boolean => ["1", "true"].includes((env.AI_KILL_SWITCH ?? "").trim().toLowerCase());

export const monthKey = (at: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(at);

const spendRef = (month: string) => { getAdminApp(); return admin.firestore().doc(`aiUsage/${month}`); };
const monthRef = (uid: string, month: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/aiMonthly/${month}`); };

/** Adds the cost of one paid call to the month total and stamps `alertedAt` the first time 80% of the budget is crossed. */
export async function recordSpend(usd: number, env: Env = process.env, at: Date = new Date()): Promise<void> {
  if (!(usd > 0)) return;
  const ref = spendRef(monthKey(at));
  const budgetMicro = aiLimits(env).budgetUsd * MICRO_USD;
  let crossed = false;
  await admin.firestore().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data() ?? {};
    const before = typeof data.spentMicroUsd === "number" ? data.spentMicroUsd : 0;
    const after = before + Math.round(usd * MICRO_USD);
    crossed = !data.alertedAt && after >= budgetMicro * ALERT_RATIO;
    tx.set(ref, { spentMicroUsd: after, ...(crossed ? { alertedAt: at.toISOString() } : {}) }, { merge: true });
  });
  if (crossed) console.warn("ai budget: 80% of the monthly cap reached");
}

/** True once the month's spend reaches the cap. Fails closed: an unreadable counter counts as exceeded. */
export async function budgetExceeded(env: Env = process.env, at: Date = new Date()): Promise<boolean> {
  try {
    const data = (await spendRef(monthKey(at)).get()).data();
    const spent = typeof data?.spentMicroUsd === "number" ? data.spentMicroUsd : 0;
    return spent >= aiLimits(env).budgetUsd * MICRO_USD;
  } catch {
    return true;
  }
}

export type Degraded = "killed" | "budget" | null;

/** A paid provider is used only while the kill switch is off and the month's budget lasts; otherwise the free local one answers. */
export async function pickProvider<P extends Named>(requested: P, local: P, env: Env = process.env): Promise<{ provider: P; degraded: Degraded }> {
  if (requested.name === local.name) return { provider: requested, degraded: null };
  if (isKilled(env)) return { provider: local, degraded: "killed" };
  if (await budgetExceeded(env)) return { provider: local, degraded: "budget" };
  return { provider: requested, degraded: null };
}

/** Atomically reserves one message of the member's monthly quota. False (nothing written) when it is used up. */
export async function reserveMonthly(uid: string, month: string, limit: number): Promise<boolean> {
  const ref = monthRef(uid, month);
  return admin.firestore().runTransaction(async (tx) => {
    const used = ((await tx.get(ref)).data()?.clubCoachAi as number | undefined) ?? 0;
    if (used + 1 > limit) return false;
    tx.set(ref, { clubCoachAi: used + 1, month }, { merge: true });
    return true;
  });
}

/** Gives one reserved message back; never goes below zero. Best effort: a failure keeps the usage counted. */
export async function releaseMonthly(uid: string, month: string): Promise<void> {
  const ref = monthRef(uid, month);
  try {
    await admin.firestore().runTransaction(async (tx) => {
      const used = ((await tx.get(ref)).data()?.clubCoachAi as number | undefined) ?? 0;
      if (used > 0) tx.set(ref, { clubCoachAi: used - 1 }, { merge: true });
    });
  } catch { /* keep the usage counted */ }
}

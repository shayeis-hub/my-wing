import { isPremium, isTrialExpired, type Plan } from "@/lib/subscription";
import { authorizeFeature } from "./evaluate";
import { deriveLegacyGrants, legacyGrandfatheredServer, type LegacyContext, type LegacyUserDoc } from "./legacy";
import type { Grant } from "./types";

export interface ShadowReport {
  legacy: { premium: boolean; locked: boolean };
  next: { premium: boolean; locked: boolean };
  match: boolean;
  /** Known, intentional differences between today's behaviour and the written spec (never auto-applied). */
  divergences: string[];
}

/** Legacy server decision: exactly what analyze-meal / wing-join compute today. */
export function legacyServerPremium(user: LegacyUserDoc, ctx: LegacyContext): boolean {
  const gf = legacyGrandfatheredServer(ctx.uid, user.email ?? "", ctx.config, ctx.auth);
  const plan = (user.subscription?.plan ?? "free") as Plan;
  return gf || isPremium("", plan, user.subscription as never, { coachAccess: user.coachAccess ?? null, bookAccess: user.bookAccess ?? null });
}

/** Legacy client lock decision (AuthGuard / useTrialLock). */
export function legacyClientLocked(user: LegacyUserDoc, ctx: LegacyContext): boolean {
  return isTrialExpired(user.email ?? "", user.subscription?.plan as Plan | undefined, ctx.createdAtMs ?? null, {
    trialStartsAt: user.trialStartsAt ?? null,
    coachAccess: user.coachAccess ?? null,
    bookAccess: user.bookAccess ?? null,
    habit1InstalledAt: ctx.habit1InstalledAt ?? null,
  });
}

export function specDivergences(grants: Grant[]): string[] {
  const out: string[] = [];
  if (grants.some((g) => g.kind === "coach_client" && g.meta?.coachPlanChecked === false)) out.push("coach_client_access_not_tied_to_coach_plan_expiry");
  if (grants.some((g) => g.kind === "store_or_paid_subscription" && g.meta?.openEnded === true)) out.push("subscription_without_expiry_relies_on_webhook");
  if (grants.some((g) => g.kind === "grandfathered")) out.push("grandfathered_open_ended_by_email_or_uid");
  out.push("expired_trial_view_only_not_enforced_on_server_writes");
  return out;
}

/**
 * Shadow comparison. `next` is computed from independent grants; `legacy` from
 * the live functions. A mismatch is a bug in the mapping, never a behaviour change.
 */
export function shadowCompare(user: LegacyUserDoc, ctx: LegacyContext, now: Date): ShadowReport {
  const serverGrants = deriveLegacyGrants(user, { ...ctx, mode: "server" });
  const lockGrants = deriveLegacyGrants(user, { ...ctx, mode: "client-lock" });
  const nextPremium = authorizeFeature(serverGrants, "wingpact_full", now).allowed;
  const nextLocked = !(authorizeFeature(lockGrants, "wingpact_full", now).allowed || authorizeFeature(lockGrants, "wingpact_trial", now).allowed);
  const legacy = { premium: legacyServerPremium(user, ctx), locked: legacyClientLocked(user, ctx) };
  const next = { premium: nextPremium, locked: nextLocked };
  return { legacy, next, match: legacy.premium === next.premium && legacy.locked === next.locked, divergences: specDivergences(serverGrants) };
}

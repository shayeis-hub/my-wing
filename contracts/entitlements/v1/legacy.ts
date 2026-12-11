import { TRIAL_DAYS, GRANDFATHERED_EMAILS } from "@/lib/subscription";
import type { Grant } from "./types";

/**
 * Maps the EXISTING Wingpact user document onto independent grants. It must
 * reproduce today's behaviour exactly (differential tests compare it with
 * lib/subscription.ts); the divergences from the future spec are reported by
 * `specDivergences`, never silently "fixed" here.
 */

export interface LegacyUserDoc {
  email?: string;
  accountType?: "personal" | "business";
  subscription?: {
    plan?: string;
    provider?: string;
    cancelPending?: boolean;
    expiresAt?: unknown;
  } | null;
  coach?: { active?: boolean; plan?: string; maxClients?: number | null; expiresAt?: string | null } | null;
  coachAccess?: { active?: boolean; coachId?: string } | null;
  bookAccess?: { active?: boolean; grantedBy?: string; sponsorPaying?: boolean } | null;
  habitProgress?: Record<string, { startedAt?: string; installedAt?: string }> | null;
  trialStartsAt?: string | null;
}

export interface LegacyContext {
  uid: string;
  /** Account creation time (ms) - the personal trial clock default. */
  createdAtMs?: number | null;
  /** config/entitlements document (server-side). */
  config?: { grandfatheredUids?: unknown; legacyEmailTrust?: unknown } | null;
  /** Verified identity from Firebase Auth (server mode). */
  auth?: { emailVerified?: boolean; email?: string | null } | null;
  /** habitProgress[habit-1 id].installedAt (book mode locks once it is set and the user is not premium). */
  habit1InstalledAt?: string | null;
  /** 'server' mirrors isPremium(...) + isGrandfatheredServer; 'client-lock' mirrors isTrialExpired's call. */
  mode?: "server" | "client-lock";
}

const lower = (s?: string | null) => (s ?? "").toLowerCase();
const isGfEmail = (e?: string | null) => !!e && GRANDFATHERED_EMAILS.map(lower).includes(lower(e));

/** Mirrors lib/server/entitlements.ts isGrandfatheredServer (without I/O). */
export function legacyGrandfatheredServer(uid: string, userDocEmail: string, cfg: LegacyContext["config"], auth: LegacyContext["auth"]): boolean {
  const c = (cfg ?? {}) as { grandfatheredUids?: unknown; legacyEmailTrust?: unknown };
  if (Array.isArray(c.grandfatheredUids) && c.grandfatheredUids.includes(uid)) return true;
  if (!isGfEmail(userDocEmail)) return false;
  if (c.legacyEmailTrust !== false) return true;
  return !!auth && auth.emailVerified === true && isGfEmail(auth.email);
}

type ParsedExpiry = { kind: "date"; ms: number } | { kind: "unknown" };
function parseExpiry(exp: unknown): ParsedExpiry {
  if (typeof exp === "string") return { kind: "date", ms: new Date(exp).getTime() };
  if (typeof exp === "object" && exp !== null) {
    const o = exp as { toDate?: () => Date; _seconds?: number };
    if (typeof o.toDate === "function") return { kind: "date", ms: o.toDate().getTime() };
    if (typeof o._seconds === "number") return { kind: "date", ms: o._seconds * 1000 };
  }
  return { kind: "unknown" };
}
const iso = (ms: number) => new Date(ms).toISOString();
const EPOCH = "1970-01-01T00:00:00.000Z";

export function deriveLegacyGrants(user: LegacyUserDoc, ctx: LegacyContext): Grant[] {
  const mode = ctx.mode ?? "server";
  const grants: Grant[] = [];
  const base = { policyVersion: 1, revision: 1 } as const;

  // 1. Lifetime ("grandfathered"): by UID list or legacy e-mail rule.
  const gf = mode === "server" ? legacyGrandfatheredServer(ctx.uid, user.email ?? "", ctx.config, ctx.auth) : isGfEmail(user.email);
  if (gf) {
    grants.push({ ...base, sourceId: `legacy:grandfathered:${ctx.uid}`, kind: "grandfathered", status: "active", validFrom: null, validUntil: null, features: ["wingpact_full"], meta: { openEnded: true } });
  }

  // 2. Dietitian's client: only the flag is consulted today (the coach's plan expiry is NOT re-checked).
  if (user.coachAccess?.active) {
    grants.push({ ...base, sourceId: `legacy:coach_client:${user.coachAccess.coachId ?? "unknown"}`, kind: "coach_client", status: "active", validFrom: null, validUntil: null, features: ["wingpact_full", "coach_client"], meta: { openEnded: true, coachPlanChecked: false } });
  }

  // 3. Book: rider on a paying sponsor, and the book's own habit-1-gated access.
  const ba = user.bookAccess;
  if (ba?.active && ba.grantedBy && ba.sponsorPaying) {
    grants.push({ ...base, sourceId: `legacy:book_rider:${ba.grantedBy}`, kind: "book_rider", status: "active", validFrom: null, validUntil: null, features: ["wingpact_full", "book_mode"], meta: { openEnded: true, sponsorUid: ba.grantedBy } });
  }

  // 4. Paid/store subscription (webhook-managed).
  const plan = user.subscription?.plan;
  if (plan === "premium" || plan === "grandfathered") {
    const sub = user.subscription ?? {};
    let validUntil: string | null = null;
    let open = true;
    if (mode === "server" && sub.cancelPending && sub.expiresAt) {
      const p = parseExpiry(sub.expiresAt);
      if (p.kind === "date") {
        open = false;
        validUntil = Number.isNaN(p.ms) ? EPOCH : iso(p.ms);
      }
    }
    grants.push({ ...base, sourceId: `legacy:subscription:${sub.provider ?? "unknown"}`, kind: "store_or_paid_subscription", status: "active", validFrom: null, validUntil, features: ["wingpact_full"], meta: { openEnded: open, provider: sub.provider ?? null, cancelPending: !!sub.cancelPending } });
  }

  // 5. App usability: book mode is free until habit 1 is installed; otherwise the 21-day personal trial.
  if (ba?.active) {
    // Legacy: free until habit 1 is installed (any truthy installedAt), then locked unless premium.
    const ended = !!ctx.habit1InstalledAt;
    grants.push({ ...base, sourceId: "legacy:book_access", kind: "book_access", status: "active", validFrom: null, validUntil: null, features: ["book_mode"], meta: { openEnded: true } });
    grants.push({ ...base, sourceId: "legacy:book_usability", kind: "book_access", status: ended ? "ended" : "active", validFrom: null, validUntil: null, features: ["wingpact_trial"], meta: { openEnded: true, endsWhenHabit1Installed: true, habit1Installed: ended } });
  } else {
    const startMs = user.trialStartsAt ? (Number.isNaN(new Date(user.trialStartsAt).getTime()) ? (ctx.createdAtMs ?? null) : new Date(user.trialStartsAt).getTime()) : (ctx.createdAtMs ?? null);
    grants.push({ ...base, sourceId: "legacy:personal_trial", kind: "personal_trial", status: "active", validFrom: null, validUntil: startMs === null ? null : iso(startMs + TRIAL_DAYS * 86_400_000), features: ["wingpact_trial"], meta: { openEnded: startMs === null, trialDays: TRIAL_DAYS } });
  }

  // 6. Dietitian (business) tooling.
  if (user.accountType === "business" && user.coach?.active) {
    const exp = user.coach.expiresAt;
    const expMs = exp ? new Date(exp).getTime() : NaN;
    const hasEnd = !!exp && !Number.isNaN(expMs);
    grants.push({ ...base, sourceId: `legacy:coach_business:${user.coach.plan ?? "unknown"}`, kind: "coach_business", status: "active", validFrom: null, validUntil: hasEnd ? iso(expMs) : null, features: ["coach_tools"], meta: { openEnded: !hasEnd, plan: user.coach.plan ?? null, maxClients: user.coach.maxClients ?? null } });
  }

  return grants;
}

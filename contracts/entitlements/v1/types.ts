/**
 * Shared entitlements contract, version 1 (DRAFT, SHADOW MODE ONLY).
 * Spec: Derech Keva spec 08 (E01-E07). Nothing here is wired into a route yet;
 * activating it requires a separate approval (see docs/entitlements/MAPPING.md).
 *
 * All timestamps are ISO-8601 UTC strings. Start is inclusive, end is exclusive.
 * Anything missing or invalid is a DENY (never a silent allow).
 */

/** Feature keys. `course:<id>` and `event:<id>` are open-ended families. */
export type FeatureKey =
  | "wingpact_full" // full personal Wingpact (AI quotas of the premium tier, unlimited wing members for the owner)
  | "wingpact_trial" // app is usable (not view-only); free-tier limits still apply
  | "community" // Derech Keva community membership (new)
  | "book_mode" // companion-app mode for the book
  | "coach_client" // client of an active dietitian
  | "coach_tools" // dietitian (business) tooling
  | `course:${string}`
  | `event:${string}`;

export type GrantKind =
  | "grandfathered"
  | "store_or_paid_subscription"
  | "coach_client"
  | "book_rider"
  | "book_access"
  | "personal_trial"
  | "coach_business"
  | "community_subscription" // new, not produced by the legacy mapping
  | "purchase"
  | "admin_grant";

export type GrantStatus = "active" | "revoked" | "ended" | "pending";

/** One independent source of entitlement. Ending one source never cancels another. */
export interface Grant {
  /** Stable: product + provider + contract/grant id (never only the provider name). */
  sourceId: string;
  kind: GrantKind;
  status: GrantStatus;
  /** Inclusive start; null = no lower bound. */
  validFrom: string | null;
  /** Exclusive end; null = no expiry. Allowed only for an explicit open-ended grant (see meta.openEnded). */
  validUntil: string | null;
  features: FeatureKey[];
  policyVersion: number;
  revision: number;
  /** Free-form, non-sensitive facts (no e-mails of third parties, no provider payloads). */
  meta?: Record<string, string | number | boolean | null>;
}

export interface FeatureWindow {
  /** null = no expiry. */
  until: string | null;
}

/** Derived, server-written snapshot. Readable by the owner; NEVER an authorization input. */
export interface EntitlementSnapshot {
  schemaVersion: 1;
  revision: number;
  computedAt: string;
  features: Record<string, FeatureWindow>;
  /** Earliest instant at which re-evaluation can change the result; null if none. */
  nextTransitionAt: string | null;
}

export type DenyReason = "no_matching_grant" | "invalid_input";

export interface AuthorizeResult {
  allowed: boolean;
  reason?: DenyReason;
}

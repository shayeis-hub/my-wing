import type { AuthorizeResult, EntitlementSnapshot, FeatureKey, Grant } from "./types";

const parse = (iso: string | null): number | null | "invalid" => {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "invalid" : ms;
};

/** A grant is in force at `now` iff active, started, not ended and well-formed. Invalid dates => not in force. */
export function isGrantInForce(g: Grant, now: Date): boolean {
  if (g.status !== "active") return false;
  const from = parse(g.validFrom);
  const until = parse(g.validUntil);
  if (from === "invalid" || until === "invalid") return false;
  const t = now.getTime();
  if (from !== null && t < from) return false;
  if (until !== null && t >= until) return false;
  return true;
}

/**
 * Pure evaluation of the union of independent grants. The time is explicit so
 * tests are deterministic. A feature has no expiry (until = null) only if some
 * in-force grant has no end; otherwise `until` is the latest end among them.
 */
export function evaluateEntitlements(grants: Grant[], now: Date, revision = 0): EntitlementSnapshot {
  const features: Record<string, { until: string | null }> = {};
  const endsAt = new Map<string, number | null>();
  let next: number | null = null;
  const consider = (ms: number | null) => {
    if (ms !== null && ms > now.getTime() && (next === null || ms < next)) next = ms;
  };

  for (const g of grants) {
    const until = parse(g.validUntil);
    const from = parse(g.validFrom);
    if (g.status === "active" && from !== "invalid" && until !== "invalid") {
      consider(from);
      if (isGrantInForce(g, now)) consider(until);
    }
    if (!isGrantInForce(g, now)) continue;
    for (const f of g.features) {
      const prev = endsAt.get(f);
      if (prev === null) continue; // already open-ended
      if (until === null) endsAt.set(f, null);
      else endsAt.set(f, prev === undefined ? (until as number) : Math.max(prev, until as number));
    }
  }
  for (const [f, ms] of endsAt) features[f] = { until: ms === null ? null : new Date(ms).toISOString() };

  return {
    schemaVersion: 1,
    revision,
    computedAt: now.toISOString(),
    features,
    nextTransitionAt: next === null ? null : new Date(next).toISOString(),
  };
}

/**
 * Deny-by-default authorization on the SOURCES (never on a possibly stale snapshot).
 * Resource ownership/sharing checks are separate and are not replaced by this.
 */
export function authorizeFeature(grants: Grant[] | null | undefined, feature: FeatureKey, now: Date): AuthorizeResult {
  if (!Array.isArray(grants) || !(now instanceof Date) || Number.isNaN(now.getTime())) {
    return { allowed: false, reason: "invalid_input" };
  }
  const ok = grants.some((g) => isGrantInForce(g, now) && g.features.includes(feature));
  return ok ? { allowed: true } : { allowed: false, reason: "no_matching_grant" };
}

/** Snapshot helper for UI hints only. */
export function snapshotHas(s: EntitlementSnapshot, feature: FeatureKey, now: Date): boolean {
  const w = s.features[feature];
  if (!w) return false;
  return w.until === null || now.getTime() < Date.parse(w.until);
}

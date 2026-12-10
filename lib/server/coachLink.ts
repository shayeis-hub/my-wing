/**
 * Single source of truth for "does this client's own coachAccess record authorize this coach?".
 * Used by coachHasClient (client-data, menus, chat...) AND the status list / daily push digest,
 * so the rules cannot drift apart.
 *
 * - Explicit revocation (active === false) always wins, even with COACH_LINK_LEGACY=1.
 * - A record naming another coach always denies, even with COACH_LINK_LEGACY=1.
 * - A corrupt record (not an object, non-string coachId, non-boolean active) is NOT a missing
 *   record: it denies.
 * - COACH_LINK_LEGACY=1 is an emergency fallback ONLY when there is no coachAccess record at all.
 */
export function coachAccessAuthorizes(coachAccess: unknown, coachId: string, legacy: boolean): boolean {
  if (coachAccess === undefined || coachAccess === null) return legacy;
  if (typeof coachAccess !== "object" || Array.isArray(coachAccess)) return false;
  const ca = coachAccess as { coachId?: unknown; active?: unknown };
  if (ca.active !== undefined && typeof ca.active !== "boolean") return false;
  if (ca.active === false) return false;
  if (typeof ca.coachId !== "string" || !ca.coachId) return false;
  return ca.coachId === coachId;
}

export const coachLinkLegacy = () => process.env.COACH_LINK_LEGACY === "1";

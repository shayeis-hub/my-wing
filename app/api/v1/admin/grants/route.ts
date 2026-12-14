import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { changeMembership, validPlan } from "@/lib/server/v1/membership";
import { audit, nowIso, testGrantsAllowed, validId, withAdmin } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/admin/grants
 *   { uid, type: "membership", active: boolean, until?: ISO, source?: "manual_grant"|"gift", plan?: "monthly"|"yearly" }   - stand-in membership (no billing exists yet; a "payment" source can only come from a future provider event)
 *   { uid, type: "purchase", contentId, active: boolean }        - stand-in purchase of a separately sold item
 * Admin only. Temporary content-module grants until the entitlements contract is activated (separate approval).
 */
export async function POST(req: Request) {
  return withAdmin(req, async (by, requestId) => {
    if (!testGrantsAllowed()) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1grants:${by}`, 30, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(b.uid) || typeof b?.active !== "boolean" || !["membership", "purchase"].includes(b?.type)) return fail(req, 400, "bad_request", "Invalid field", requestId);
    if (b.type === "purchase" && (typeof b.contentId !== "string" || !validId(b.contentId))) return fail(req, 400, "bad_request", "Invalid field: contentId", requestId);
    if (b.until !== undefined && b.until !== null && (typeof b.until !== "string" || !Number.isFinite(Date.parse(b.until)))) return fail(req, 400, "bad_request", "Invalid field: until", requestId);
    getAdminApp();
    const db = admin.firestore();
    if (!(await db.doc(`users/${b.uid}`).get()).exists) return fail(req, 404, "not_found", "User not found", requestId);
    if (b.type === "membership") {
      // Same document and same legacy fields as before (status, until, updatedAt, by), now with an explicit source and an event.
      const src = b.source ?? "manual_grant";
      if (!["manual_grant", "gift"].includes(src) || !validPlan(b.plan)) return fail(req, 400, "bad_request", "Invalid field: source or plan", requestId);
      const r = await changeMembership(b.uid, b.active ? { type: "grant", source: src, plan: b.plan ?? null, until: b.until ?? null } : { type: "revoke" }, by);
      if (!r.ok) return fail(req, 400, "bad_request", "Invalid membership change: " + r.code, requestId);
    } else {
      const ref = db.doc(`users/${b.uid}/clubPurchases/${b.contentId}`);
      if (b.active) await ref.set({ grantedAt: nowIso(), by }); else await ref.delete();
    }
    await audit(db, by, `grant.${b.type}.${b.active ? "on" : "off"}`, { uid: b.uid, contentId: b.contentId ?? null }, requestId);
    return json(req, 200, { ok: true, requestId }, requestId);
  });
}

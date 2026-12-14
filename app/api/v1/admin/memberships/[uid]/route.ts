import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { withAdmin } from "@/lib/server/v1/content";
import { adminRow, memberEvents, type MembershipDoc } from "@/lib/server/v1/membership";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * GET /api/v1/admin/memberships/{uid} - one member's membership state, event history (newest first, bounded) and the ids of
 * separately bought items (so an admin can see they are unaffected by the membership). Admin only. No profile or content data.
 */
export async function GET(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  return withAdmin(req, async (by, requestId) => {
    const { uid } = await ctx.params;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return fail(req, 400, "bad_request", "Invalid uid", requestId);
    if (!(await allowRate(`v1adminmem:${by}`, 120, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    getAdminApp();
    const db = admin.firestore();
    const [memS, userS] = [await db.doc(`users/${uid}/clubMembership/main`).get(), await db.doc(`users/${uid}`).get()];
    if (!memS.exists && !userS.exists) return fail(req, 404, "not_found", "User not found", requestId);
    const { events, truncated } = await memberEvents(uid);
    const p = await db.collection(`users/${uid}/clubPurchases`).limit(51).get();
    const ids = p.docs.slice(0, 50).map((d) => d.id);
    return json(req, 200, { membership: adminRow(uid, memS.exists ? (memS.data() as MembershipDoc) : undefined, Date.now()), events, eventsTruncated: truncated, purchases: { ids, truncated: p.docs.length > 50 }, requestId }, requestId);
  });
}

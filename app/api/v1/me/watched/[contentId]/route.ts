import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, nowIso, publishedRef, validId } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ contentId: string }> };

/**
 * PUT /api/v1/me/watched/{contentId} - marks a recording as watched by the caller (owner only, uid from the token).
 * The item must be a published recording the caller may read. Idempotent: the first watch time is kept.
 */
export async function PUT(req: Request, ctx: Ctx) {
  return withAuth(req, async (uid, requestId) => {
    const { contentId } = await ctx.params;
    if (!validId(contentId)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1watched:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    const pub = await publishedRef(contentId).get();
    const c = pub.exists ? (pub.data() as { kind?: string; access?: string }) : null;
    if (!c || c.kind !== "הקלטה" || !(await canAccess(uid, await isAdminUid(uid), { id: contentId, access: c.access ?? "" }))) return fail(req, 404, "not_found", "Not found", requestId);
    getAdminApp();
    const ref = admin.firestore().doc(`users/${uid}/watchedRecordings/${contentId}`);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (s.exists) return s.data() as { watchedAt: string };
      const next = { watchedAt: nowIso() };
      tx.set(ref, next);
      return next;
    });
    return json(req, 200, { contentId, watchedAt: out.watchedAt, requestId }, requestId);
  });
}

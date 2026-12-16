import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, memberView, publishedRef, validId } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/content/{id} - the published snapshot, or 404 (same answer for "missing", "unpublished" and "not entitled": no existence leak). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const s = await publishedRef(id).get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    const c = s.data() as any;
    if (!(await canAccess(uid, await isAdminUid(uid), { id, access: c.access }))) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { id, ...(await memberView(c)), requestId }, requestId);
  });
}

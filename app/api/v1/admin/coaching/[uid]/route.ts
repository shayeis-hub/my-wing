import { fail, json, preflight } from "@/lib/server/v1/http";
import { validId, withAdmin } from "@/lib/server/v1/content";
import { adminThread, threadRef } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/coaching/{uid} - staff read of ONE conversation. Only conversations that exist; reading is allowed to any admin. */
export async function GET(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  return withAdmin(req, async (adminUid, requestId) => {
    const { uid } = await ctx.params;
    if (!validId(uid)) return fail(req, 400, "invalid_id", "Invalid id", requestId);
    if (!(await threadRef(uid).get()).exists) return fail(req, 404, "not_found", "No such conversation", requestId);
    const v = await adminThread(uid);
    const assignedToMe = (await threadRef(uid).get()).data()?.assignedTo === adminUid;
    return json(req, 200, { ...v, thread: { ...v.thread, assignedToMe }, requestId }, requestId);
  });
}

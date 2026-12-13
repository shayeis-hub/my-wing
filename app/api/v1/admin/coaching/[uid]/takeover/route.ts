import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, validId, withAdmin } from "@/lib/server/v1/content";
import { adminThread, threadRef, transition } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST /api/v1/admin/coaching/{uid}/takeover - staff takeover (idempotent; a conversation held by another admin answers 409). */
export async function POST(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  return withAdmin(req, async (adminUid, requestId) => {
    const { uid } = await ctx.params;
    if (!validId(uid)) return fail(req, 400, "invalid_id", "Invalid id", requestId);
    getAdminApp();
    if (!(await threadRef(uid).get()).exists) return fail(req, 404, "not_found", "No such conversation", requestId);
    const name = (await admin.auth().getUser(adminUid).catch(() => null))?.displayName ?? null;
    const r = await transition(uid, "takeover", { uid: adminUid, name });
    if (!r.ok) return fail(req, 409, r.code, "The conversation is held by another staff member", requestId);
    if (r.changed) await audit(admin.firestore(), adminUid, "coaching.takeover", { uid }, requestId);
    const v = await adminThread(uid);
    return json(req, 200, { ...v, thread: { ...v.thread, assignedToMe: r.thread.assignedTo === adminUid }, changed: r.changed, requestId }, requestId);
  });
}

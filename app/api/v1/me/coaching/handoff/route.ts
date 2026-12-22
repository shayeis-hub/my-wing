import { getAdminApp } from "@/lib/firebase/admin";
import { fail, json, msgCursor, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid } from "@/lib/server/v1/content";
import { ownView, transition } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST /api/v1/me/coaching/handoff { action: "request" | "cancel" } - the member asks for a human, or withdraws the request. Idempotent. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    if (!(await canAccess(uid, adminFlag, { id: "club", access: "חברים" }))) return fail(req, 403, "membership_required", "An active membership is required", requestId);
    let body: any; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (body?.action !== "request" && body?.action !== "cancel") return fail(req, 400, "invalid_action", "action must be request or cancel", requestId);
    const r = await transition(uid, body.action === "request" ? "request_human" : "cancel_human", null);
    if (!r.ok) return fail(req, 409, r.code, "The conversation is already with a human", requestId);
    return json(req, 200, { ...(await ownView(uid, msgCursor(body?.after))), changed: r.changed, requestId }, requestId);
  });
}

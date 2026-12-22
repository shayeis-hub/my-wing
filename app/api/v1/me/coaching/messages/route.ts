import { getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { detectRisk } from "@/lib/server/safety/detect";
import { fail, json, msgCursor, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid } from "@/lib/server/v1/content";
import { ownView, parseText, sendMemberMessage, validClientId } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/me/coaching/messages { text, clientId? }
 * Saves the member's message in their own private thread. In AI mode the (local) provider answers once; in waiting/human mode
 * only the message is saved and staff is notified through the status mirror. `clientId` makes retries idempotent.
 */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    if (!(await canAccess(uid, adminFlag, { id: "club", access: "חברים" }))) return fail(req, 403, "membership_required", "An active membership is required", requestId);
    let body: any; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const text = parseText(body?.text);
    if (!text) return fail(req, 400, "invalid_text", "Message must be 1-1000 characters", requestId);
    if (body?.clientId !== undefined && !validClientId(body.clientId)) return fail(req, 400, "invalid_client_id", "Invalid clientId", requestId);
    if (!(await allowRate(`v1coach:${uid}`, 30, 3600)) && !detectRisk(text).length) return fail(req, 429, "rate_limited", "Too many messages, try again later", requestId);
    const result = await sendMemberMessage(uid, adminFlag, text, body?.clientId ?? null);
    return json(req, result.replay ? 200 : 201, { ...(await ownView(uid, msgCursor(body?.after))), result, requestId }, requestId);
  });
}

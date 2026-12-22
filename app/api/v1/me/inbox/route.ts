import { getAdminApp } from "@/lib/firebase/admin";
import { json, preflight, sinceParam, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid } from "@/lib/server/v1/content";
import { listInbox } from "@/lib/server/v1/inbox";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/inbox - the caller's OWN club updates (newest first, max 50) and the unread count. Locked without an active membership. */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    if (!(await canAccess(uid, await isAdminUid(uid), { id: "club", access: "חברים" }))) return json(req, 200, { entitled: false, items: [], unread: 0, requestId }, requestId);
    return json(req, 200, { entitled: true, ...(await listInbox(uid, sinceParam(req))), requestId }, requestId);
  });
}

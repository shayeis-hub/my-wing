import { getAdminApp } from "@/lib/firebase/admin";
import { json, msgCursor, preflight, queryOf, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid } from "@/lib/server/v1/content";
import { ownView } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/coaching - the caller's OWN private conversation (state + latest messages; ?after=seq polls, ?before=seq pages back). Locked without an active membership. */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    if (!(await canAccess(uid, adminFlag, { id: "club", access: "חברים" }))) return json(req, 200, { entitled: false, requestId }, requestId);
    return json(req, 200, { ...(await ownView(uid, msgCursor(queryOf(req, "after"), queryOf(req, "before")))), requestId }, requestId);
  });
}

import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { nowIso } from "@/lib/server/v1/content";
import { appUrl, seatRef, validWingId, wingMemberView, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/club-wing - the caller's own seat ({ wing: null } when none or expired). */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const now = nowIso();
    const ss = await seatRef(uid).get();
    const seat = ss.exists ? (ss.data() as any) : null;
    if (!seat || !validWingId(String(seat.wingId)) || !(seat.status === "מחובר" || (seat.expiresAt && seat.expiresAt > now))) return json(req, 200, { wing: null, expired: !!seat, requestId }, requestId);
    const ws = await wingRef(seat.wingId).get();
    if (!ws.exists) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { wing: wingMemberView(seat.wingId, ws.data(), now, seat), appUrl: seat.status === "שמור" ? appUrl() : null, requestId }, requestId);
  });
}

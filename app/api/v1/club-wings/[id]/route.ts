import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { nowIso } from "@/lib/server/v1/content";
import { seatRef, validWingId, wingMemberView, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/club-wings/{id} - one wing. Drafts and archived wings are invisible (404); a closed wing only to its own members. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validWingId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const [ws, ss] = await Promise.all([wingRef(id).get(), seatRef(uid).get()]);
    const w = ws.exists ? (ws.data() as any) : null;
    const now = nowIso();
    const seat = ss.exists ? (ss.data() as any) : null;
    const mine = seat && seat.wingId === id && (seat.status === "מחובר" || (seat.expiresAt && seat.expiresAt > now)) ? seat : null;
    if (!w || w.status === "טיוטה" || w.status === "ארכיון" || (w.status === "סגורה" && !mine)) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { ...wingMemberView(id, w, now, mine), requestId }, requestId);
  });
}

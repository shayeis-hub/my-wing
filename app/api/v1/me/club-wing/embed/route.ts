import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { seatRef } from "@/lib/server/v1/clubWings";
import { allowedBase, clubEmbedEnabled, wingpactEmbedToken } from "@/lib/server/clubLinkClient";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/me/club-wing/embed - embed pilot. For a member whose club seat is CONNECTED to an app account, answers { url }:
 * the Wingpact start page with a one-time sign-in token in the URL fragment (never sent to a server or logged). 404 unless CLUB_EMBED_ENABLED=1.
 */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!clubEmbedEnabled()) return fail(req, 404, "not_found", "Not found", requestId);
    const ss = await seatRef(uid).get();
    const seat = ss.exists ? (ss.data() as any) : null;
    if (!seat || seat.status !== "מחובר" || typeof seat.appUid !== "string") return fail(req, 409, "not_linked", "Not connected to the app", requestId);
    const base = (process.env.WINGPACT_API_URL ?? "").replace(/\/+$/, "");
    const r = await wingpactEmbedToken(seat.appUid);
    if (!r || !r.ok || typeof r.json?.token !== "string" || !allowedBase(base)) return fail(req, 502, "upstream_unavailable", "App unavailable", requestId);
    return json(req, 200, { url: `${base}/embed/start#t=${r.json.token}`, requestId }, requestId);
  });
}

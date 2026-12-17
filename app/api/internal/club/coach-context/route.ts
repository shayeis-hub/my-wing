import { NextResponse } from "next/server";
import { guard } from "@/lib/server/v1/clubLink";
import { loadCoachContext } from "@/lib/server/coachContext";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/internal/club/coach-context  { appUid }   (server-to-server, header x-club-link-secret)
 * Called by the club API for a member whose club seat is connected to `appUid`. Returns a short number-only summary of the member's
 * last 14 days, and ONLY when they turned on `aiProcessing`; otherwise { consent: false } and no tracking data is read. Nothing is
 * stored. No free text, photos or weight. 404 until CLUB_LINK_SECRET is configured.
 */
export async function POST(req: Request) {
  const denied = await guard(req, crypto.randomUUID()); if (denied) return denied;
  let b: unknown; try { b = await req.json(); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }
  const appUid = (b as { appUid?: unknown } | null)?.appUid;
  if (typeof appUid !== "string" || !UID.test(appUid)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  return NextResponse.json(await loadCoachContext(appUid), { headers: { "Cache-Control": "no-store" } });
}

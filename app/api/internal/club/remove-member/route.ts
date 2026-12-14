import { NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { guard } from "@/lib/server/v1/clubLink";
import { removeMemberWithSuccession } from "@/lib/server/wingMembership";

export const dynamic = "force-dynamic";
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * POST /api/internal/club/remove-member  { appUid, appWingId }   (server-to-server, header x-club-link-secret)
 * Called by the club API when a member switches wings after being connected: removes the member from the old CLUB wing in the app.
 * Refuses non-club wings and the fixed club owner. The club seat is handled by the caller (skipClubRelease). Idempotent.
 */
export async function POST(req: Request) {
  const denied = await guard(req, crypto.randomUUID()); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }
  if (typeof b?.appUid !== "string" || !ID.test(b.appUid) || typeof b?.appWingId !== "string" || !ID.test(b.appWingId)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  if (b.appUid === process.env.CLUB_OWNER_UID) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  getAdminApp(); const db = admin.firestore();
  const ws = await db.doc(`wings/${b.appWingId}`).get();
  if (!ws.exists) return NextResponse.json({ removed: false });
  const w = ws.data() as any;
  if (w.isClubWing !== true) return NextResponse.json({ error: "not_a_club_wing" }, { status: 403 });
  if (!(Array.isArray(w.memberIds) ? w.memberIds : []).includes(b.appUid)) return NextResponse.json({ removed: false });
  await removeMemberWithSuccession(b.appWingId, b.appUid, { skipClubRelease: true });
  // The shared helper clears wingId only; also drop this wing from the user's list so it no longer shows in the switcher.
  const uref = db.doc(`users/${b.appUid}`); const us = await uref.get();
  if (us.exists) { const u = us.data() as any; await uref.set({ ...u, wingIds: (Array.isArray(u.wingIds) ? u.wingIds : []).filter((x: string) => x !== b.appWingId) }); }
  return NextResponse.json({ removed: true });
}

import { NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { guard } from "@/lib/server/v1/clubLink";
import { clubEmbedEnabled } from "@/lib/server/clubLinkClient";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/internal/club/embed-token  { appUid }   (server-to-server, header x-club-link-secret)
 * Embed pilot: called by the club API for a member whose club seat is connected to `appUid`. Issues a Firebase custom token so the
 * Wingpact screens can open inside the club already signed in. Only for an account that is a member of a CLUB wing (isClubWing),
 * so it cannot be used to mint a token for an ordinary Wingpact user. The token is short-lived (Firebase: 1 hour) and is meant to be used at once.
 * 404 until CLUB_LINK_SECRET is set, and unless CLUB_EMBED_ENABLED=1.
 */
export async function POST(req: Request) {
  const denied = await guard(req, crypto.randomUUID()); if (denied) return denied;
  if (!clubEmbedEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  let b: any; try { b = await req.json(); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }
  if (typeof b?.appUid !== "string" || !UID.test(b.appUid)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  getAdminApp(); const db = admin.firestore();
  const us = await db.doc(`users/${b.appUid}`).get();
  if (!us.exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const wid = (us.data() as any).wingId;
  const ws = typeof wid === "string" && wid ? await db.doc(`wings/${wid}`).get() : null;
  const w = ws?.exists ? (ws.data() as any) : null;
  if (!w || w.isClubWing !== true || !Array.isArray(w.memberIds) || !w.memberIds.includes(b.appUid)) return NextResponse.json({ error: "not_club_member" }, { status: 403 });
  const token = await admin.auth().createCustomToken(b.appUid, { embed: true });
  return NextResponse.json({ token });
}

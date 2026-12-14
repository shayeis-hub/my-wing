import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { guard } from "@/lib/server/v1/clubLink";

export const dynamic = "force-dynamic";
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * POST /api/internal/club/create-wing  { clubWingId, name }   (server-to-server, header x-club-link-secret)
 * Called by the club API when an admin publishes a club wing: opens the matching app wing owned by the fixed club account
 * (env CLUB_OWNER_UID, a shared technical account) and answers { appWingId }. Idempotent by clubWingId. Does not touch the
 * owner's own wingId. 404 until CLUB_LINK_SECRET is configured; 503 without CLUB_OWNER_UID or if that user does not exist.
 */
export async function POST(req: Request) {
  const denied = await guard(req, crypto.randomUUID()); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }
  const name = typeof b?.name === "string" ? b.name.trim() : "";
  if (typeof b?.clubWingId !== "string" || !ID.test(b.clubWingId) || name.length < 1 || name.length > 80) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const owner = process.env.CLUB_OWNER_UID;
  if (!owner) return NextResponse.json({ error: "owner_not_configured" }, { status: 503 });
  getAdminApp(); const db = admin.firestore();
  const ou = await db.doc(`users/${owner}`).get();
  if (!ou.exists) return NextResponse.json({ error: "owner_not_found" }, { status: 503 });
  const existing = await db.collection("wings").where("clubWingId", "==", b.clubWingId).limit(1).get();
  if (!existing.empty) return NextResponse.json({ appWingId: existing.docs[0].id, created: false });
  const ref = db.collection("wings").doc();
  await ref.set({
    name, ownerId: owner, memberIds: [owner], members: [{ uid: owner, displayName: (ou.data() as any).displayName || "צוות דרך קבע" }],
    inviteToken: randomBytes(12).toString("base64url"), createdAt: admin.firestore.FieldValue.serverTimestamp(), clubWingId: b.clubWingId, isClubWing: true,
  });
  return NextResponse.json({ appWingId: ref.id, created: true });
}

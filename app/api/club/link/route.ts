import { NextRequest, NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { clubConfirm, clubResolve, linkEnabled } from "@/lib/server/clubLinkClient";

export const dynamic = "force-dynamic";

/**
 * POST /api/club/link   (signed-in user; called once after sign-in by the app, PR 3c)
 * Connects a Derech Keva member to the app wing they chose in the club portal, matched by the VERIFIED e-mail of the
 * caller's own token (never from the request body). Order: resolve (club) -> confirm (club) -> join the app wing, so a seat
 * already connected to another app account is refused before anything changes, and a failed join is healed by the next call
 * (every step is idempotent). Behind CLUB_LINK_ENABLED (off by default): when off it answers { enabled:false } without any call.
 * Answers never include other wings or members.
 * E-mail ownership proof: an account whose e-mail is NOT verified (e-mail + password sign-up) can still connect when the body carries
 * { proof } - the one-time token the club portal gave the member. The e-mail is still the token's own e-mail (never the body's) and the club
 * checks that the proof belongs to exactly that e-mail and seat. A verified e-mail never sends the proof (so it is not spent).
 */
const PROOF = /^[A-Za-z0-9_-]{43}$/;
export async function POST(req: NextRequest) {
  if (!linkEnabled()) return NextResponse.json({ enabled: false });
  const header = req.headers.get("authorization") ?? "";
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  getAdminApp();
  let uid: string, email = "", name = "", picture = "", verified = false;
  try {
    const d = await admin.auth().verifyIdToken(m[1].trim());
    uid = d.uid; verified = d.email_verified === true; email = (d.email ?? "").trim().toLowerCase(); name = d.name ?? ""; picture = d.picture ?? "";
  } catch { return NextResponse.json({ error: "Unauthorized" }, { status: 401 }); }
  let proof: string | null = null;
  if (!verified) {
    const b = await req.json().catch(() => null);
    if (typeof b?.proof === "string" && PROOF.test(b.proof)) proof = b.proof;
  }
  if (!email || (!verified && !proof)) return NextResponse.json({ enabled: true, linked: false });
  if (!(await allowRate(`clublink:${uid}`, 10, 60))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const r = await clubResolve(email, proof ? { proof, appUid: uid } : undefined);
  if (!r) return NextResponse.json({ enabled: true, linked: false, retry: true });
  const link = r.ok ? r.json?.link : null;
  if (!link) return NextResponse.json({ enabled: true, linked: false, ...(proof && r.json?.reason === "bad_proof" ? { reason: "bad_proof" } : {}) });

  const db = admin.firestore();
  const userRef = db.doc(`users/${uid}`), wingRef = db.doc(`wings/${link.appWingId}`);
  // A brand-new sign-up may not have its user document yet: try again next time instead of creating it here.
  if (!(await userRef.get()).exists) return NextResponse.json({ enabled: true, linked: false, retry: true });

  const c = await clubConfirm(email, uid, proof ?? undefined);
  if (!c) return NextResponse.json({ enabled: true, linked: false, retry: true });
  if (!c.ok) return NextResponse.json({ enabled: true, linked: false, reason: String(c.json?.code ?? "refused") });

  const out = await db.runTransaction(async (tx) => {
    const [ws, us] = await Promise.all([tx.get(wingRef), tx.get(userRef)]);
    if (!ws.exists || !us.exists) return { missing: true } as const;
    const w = ws.data() as any, u = us.data() as any;
    const memberIds: string[] = Array.isArray(w.memberIds) ? w.memberIds : [];
    const already = memberIds.includes(uid);
    if (!already) {
      const member = { uid, displayName: u.displayName || name || "חבר/ה", ...((u.photoURL || picture) ? { photoURL: u.photoURL || picture } : {}) };
      tx.set(wingRef, { ...w, memberIds: [...memberIds, uid], members: [...(Array.isArray(w.members) ? w.members : []), member] });
      const wingIds: string[] = Array.isArray(u.wingIds) ? u.wingIds : [];
      tx.set(userRef, { ...u, wingId: link.appWingId, wingIds: wingIds.includes(link.appWingId) ? wingIds : [...wingIds, link.appWingId] });
    }
    return { already } as const;
  });
  if ("missing" in out) return NextResponse.json({ enabled: true, linked: false, retry: true });
  return NextResponse.json({ enabled: true, linked: true, again: out.already, wingId: link.appWingId, wingName: link.wingName });
}

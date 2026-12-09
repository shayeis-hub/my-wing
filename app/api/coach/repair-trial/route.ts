/**
 * Self-service repair for the authenticated coach, for accounts hit by the old
 * checkout bug where clicking "buy" overwrote a working free trial with an
 * inactive paid plan (plan!=free, active=false) while leaving the original
 * free-trial expiresAt behind. Restores the free trial they actually still have.
 *
 * Only touches the caller's own doc, and only when the exact corruption
 * signature is present — a no-op otherwise.
 */
import { NextRequest, NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { getUidFromRequest } from "@/lib/server/auth";
import { COACH_FREE_TRIAL_DAYS } from "@/lib/subscription";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const uid = await getUidFromRequest(req);
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    getAdminApp();
    const db = admin.firestore();
    const userRef = db.collection("users").doc(uid);
    const coach = (await userRef.get()).data()?.coach;
    if (!coach) return NextResponse.json({ ok: true, repaired: false });

    const expiryMs = coach.expiresAt ? new Date(coach.expiresAt).getTime() : 0;
    const corrupted =
      coach.active === false &&
      coach.plan !== "free" &&
      expiryMs > Date.now() && // leftover free-trial expiry still valid
      // A genuine free trial never runs longer than COACH_FREE_TRIAL_DAYS from
      // now, was never admin-granted, and is repaired at most once. Anything
      // else (an admin-granted plan deactivated on purpose, a long expiry) is
      // NOT repaired, so this route cannot be used to extend or resurrect access.
      expiryMs <= Date.now() + COACH_FREE_TRIAL_DAYS * 86_400_000 &&
      !coach.grantedBy &&
      !coach.trialRepairedAt;

    if (!corrupted) return NextResponse.json({ ok: true, repaired: false });

    await userRef.update({
      coach: { plan: "free", maxClients: 1, active: true, expiresAt: coach.expiresAt, trialRepairedAt: new Date().toISOString() },
      coachCheckout: admin.firestore.FieldValue.delete(),
    });
    return NextResponse.json({ ok: true, repaired: true });
  } catch (err) {
    console.error("Coach repair-trial error:", err);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}

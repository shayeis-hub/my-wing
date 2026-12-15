import { createHash, timingSafeEqual } from "crypto";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { canAccess, isAdminUid } from "@/lib/server/v1/content";
import { fail, preflight } from "@/lib/server/v1/http";
import { seatRef, validWingId, wingRef } from "@/lib/server/v1/clubWings";

/**
 * Derech Keva <-> Wingpact link (PR 3a): server-to-server endpoints used by the Wingpact app backend, never by browsers.
 * Auth is one shared secret (env CLUB_LINK_SECRET) sent as `x-club-link-secret`. Without the env var the routes answer 404,
 * so nothing is reachable until the secret is configured. No CORS: browsers cannot call these.
 * The match key is the verified, lower-cased e-mail stored on the member's seat (`emailLower`); the caller (Wingpact) takes
 * it from a verified token, not from user input.
 */
export const LINK_RATE = { max: 120, windowSec: 60 };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
const sha = (s: string) => createHash("sha256").update(s).digest();

export const normEmail = (v: unknown): string | null => (typeof v === "string" && v.length <= 254 && EMAIL.test(v.trim()) ? v.trim().toLowerCase() : null);

export { preflight };
export async function guard(req: Request, requestId: string): Promise<Response | null> {
  const secret = process.env.CLUB_LINK_SECRET;
  if (!secret || secret.length < 24) return fail(req, 404, "not_found", "Not found", requestId);
  const given = req.headers.get("x-club-link-secret") ?? "";
  if (!timingSafeEqual(sha(given), sha(secret))) return fail(req, 401, "unauthenticated", "Invalid credentials", requestId);
  if (!(await allowRate("clublink", LINK_RATE.max, LINK_RATE.windowSec))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
  return null;
}

export type SeatHit = { uid: string; seat: any; live: boolean };
const alive = (s: any, now: string) => !!s && (s.status === "מחובר" || (!!s.expiresAt && s.expiresAt > now));

/** The member's seat for an e-mail. Prefers a live seat when several exist. */
export async function seatByEmail(email: string, now: string): Promise<SeatHit | null> {
  getAdminApp();
  const snap = await admin.firestore().collection("clubWingSeats").where("emailLower", "==", email).limit(5).get();
  const hits = snap.docs.map((d: any) => ({ uid: d.id as string, seat: d.data(), live: alive(d.data(), now) }));
  return hits.find((h) => h.live) ?? hits[0] ?? null;
}
export async function seatByAppUid(appUid: string): Promise<SeatHit | null> {
  getAdminApp();
  const snap = await admin.firestore().collection("clubWingSeats").where("appUid", "==", appUid).limit(1).get();
  const d = snap.docs[0];
  return d ? { uid: d.id, seat: d.data(), live: true } : null;
}
export const entitled = async (uid: string) => canAccess(uid, await isAdminUid(uid), { id: "club-wings", access: "חברים" }, Date.now());
export { seatRef, validWingId, wingRef };

/**
 * Proof of e-mail ownership (PR 1 of the e-mail-proof work). A member who presses "continue to the app" in the club portal gets a
 * one-time token (see me/club-wing/link-token). The Wingpact backend sends it back with resolve/confirm, which lets an app account
 * whose e-mail is NOT verified (e-mail + password sign-up) connect to the wing that the club already knows belongs to that e-mail.
 * Stored only as a hash: clubLinkTokens/{sha256hex(token)} = { uid, emailLower, wingId, createdAt, expiresAt, usedAt, appUid }.
 * The token is bound to the seat (uid, e-mail and wing at issue time), lives PROOF_TTL_MIN minutes and is consumed by confirm.
 */
export const PROOF_TTL_MIN = 30;
const PROOF = /^[A-Za-z0-9_-]{43}$/;
export const validProof = (v: unknown): v is string => typeof v === "string" && PROOF.test(v);
export const proofRef = (token: string) => { getAdminApp(); return admin.firestore().doc(`clubLinkTokens/${createHash("sha256").update(token).digest("hex")}`); };

/** Pure decision: does this token document prove `email` for this seat? An unused token must be unexpired; a used one only for the app uid that used it (retries). */
export function proofValid(t: any, uid: string, seat: any, email: string, now: string, appUid?: string | null): boolean {
  if (!t || t.emailLower !== email || t.uid !== uid || !seat || t.wingId !== seat.wingId) return false;
  if (t.usedAt) return typeof appUid === "string" && t.appUid === appUid;
  return typeof t.expiresAt === "string" && t.expiresAt > now;
}

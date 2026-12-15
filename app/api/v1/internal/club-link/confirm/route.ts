import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, fail } from "@/lib/server/v1/http";
import { audit, nowIso } from "@/lib/server/v1/content";
import { entitled, guard, normEmail, proofRef, proofValid, seatByEmail, seatRef, validProof, validWingId, wingRef } from "@/lib/server/v1/clubLink";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/v1/internal/club-link/confirm  { email, appUid, proof? }   (server-to-server, secret header)
 * With `proof` (one-time e-mail-ownership token) the token is checked and consumed in the same transaction as the seat; a token
 * already used by the same appUid is accepted again (retry), by anyone else or invalid/expired it is 403 bad_proof.
 * Called by Wingpact after it has put the user in the app wing: the seat becomes "מחובר" (never expires) and remembers the app uid.
 * Idempotent for the same appUid; a different appUid on a connected seat is 409 already_linked; an expired reservation is 409 expired.
 */
export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  const denied = await guard(req, requestId); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
  const email = normEmail(b?.email); if (!email) return fail(req, 400, "bad_request", "Invalid field: email", requestId);
  if (typeof b?.appUid !== "string" || !UID.test(b.appUid)) return fail(req, 400, "bad_request", "Invalid field: appUid", requestId);
  if (b?.proof !== undefined && !validProof(b.proof)) return fail(req, 400, "bad_request", "Invalid field: proof", requestId);
  const now = nowIso();
  const hit = await seatByEmail(email, now);
  if (!hit || !validWingId(String(hit.seat.wingId))) return fail(req, 404, "not_found", "No seat for this e-mail", requestId);
  if (!(await entitled(hit.uid))) return fail(req, 403, "not_entitled", "Active club membership required", requestId);
  getAdminApp(); const db = admin.firestore();
  const out = await db.runTransaction(async (tx) => {
    const [ss, ws, ts] = await Promise.all([tx.get(seatRef(hit.uid)), tx.get(wingRef(hit.seat.wingId)), b.proof !== undefined ? tx.get(proofRef(b.proof)) : Promise.resolve(null)]);
    const seat = ss.exists ? (ss.data() as any) : null, w = ws.exists ? (ws.data() as any) : null;
    if (!seat || !w || !w.appWingId || w.status === "ארכיון") return { code: "not_found" } as const;
    const tok = ts && ts.exists ? (ts.data() as any) : null;
    if (b.proof !== undefined) {
      if (!proofValid(tok, hit.uid, seat, email, now, b.appUid)) return { code: "bad_proof" } as const;
    }
    const consume = () => { if (b.proof !== undefined && !tok.usedAt) tx.set(proofRef(b.proof), { ...tok, usedAt: now, appUid: b.appUid }); };
    if (seat.status === "מחובר") return seat.appUid === b.appUid ? (consume(), { ok: true, again: true, w, seat } as const) : ({ code: "already_linked" } as const);
    if (!(seat.expiresAt && seat.expiresAt > now)) return { code: "expired" } as const;
    const next = { ...seat, status: "מחובר", expiresAt: null, linkedAt: now, appUid: b.appUid };
    consume();
    tx.set(seatRef(hit.uid), next);
    tx.set(wingRef(hit.seat.wingId), { ...w, seats: { ...(w.seats ?? {}), [hit.uid]: { status: "מחובר", expiresAt: null } } });
    return { ok: true, again: false, w, seat: next } as const;
  });
  if ("code" in out) return fail(req, out.code === "not_found" ? 404 : out.code === "bad_proof" ? 403 : 409, String(out.code), out.code === "expired" ? "Reservation expired" : out.code === "already_linked" ? "Seat already connected to another app account" : out.code === "bad_proof" ? "Invalid or used proof" : "Not found", requestId);
  if (!out.again) await audit(db, "wingpact", "club_wing_linked", { wingId: hit.seat.wingId }, requestId).catch(() => {});
  return json(req, 200, { ok: true, again: out.again, clubWingId: hit.seat.wingId, appWingId: out.w.appWingId, requestId }, requestId);
}

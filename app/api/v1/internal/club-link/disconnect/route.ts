import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, fail } from "@/lib/server/v1/http";
import { audit } from "@/lib/server/v1/content";
import { guard, seatByAppUid, seatRef, validWingId, wingRef } from "@/lib/server/v1/clubLink";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/v1/internal/club-link/disconnect  { appUid }   (server-to-server, secret header)
 * Called by Wingpact when the user leaves the app wing or deletes the app account: frees the seat (wing seat map and pointer).
 * Idempotent: no seat for that app uid answers { released: false }.
 */
export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  const denied = await guard(req, requestId); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
  if (typeof b?.appUid !== "string" || !UID.test(b.appUid)) return fail(req, 400, "bad_request", "Invalid field: appUid", requestId);
  const hit = await seatByAppUid(b.appUid);
  if (!hit) return json(req, 200, { released: false, requestId }, requestId);
  getAdminApp(); const db = admin.firestore(); const wid = String(hit.seat.wingId);
  await db.runTransaction(async (tx) => {
    const ss = await tx.get(seatRef(hit.uid));
    if (!ss.exists || (ss.data() as any).appUid !== b.appUid) return;
    const ws = validWingId(wid) ? await tx.get(wingRef(wid)) : null;
    if (ws?.exists) { const w = ws.data() as any; const seats = { ...(w.seats ?? {}) }; delete seats[hit.uid]; tx.set(wingRef(wid), { ...w, seats }); }
    tx.delete(seatRef(hit.uid));
  });
  await audit(db, "wingpact", "club_wing_disconnected", { wingId: wid }, requestId).catch(() => {});
  return json(req, 200, { released: true, requestId }, requestId);
}

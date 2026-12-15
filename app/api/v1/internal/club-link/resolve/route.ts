import { json, fail } from "@/lib/server/v1/http";
import { nowIso } from "@/lib/server/v1/content";
import { entitled, guard, normEmail, proofRef, proofValid, seatByEmail, validProof, validWingId, wingRef } from "@/lib/server/v1/clubLink";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/internal/club-link/resolve  { email, proof?, appUid? }   (server-to-server, secret header)
 * `proof` is the one-time e-mail-ownership token; when sent it must be valid for this e-mail and seat, else { link: null, reason: "bad_proof" }.
 * A token already used is accepted only together with the `appUid` that used it (a retry after a half-finished link).
 * -> { link: { clubWingId, appWingId, wingName, seatStatus, clubUid } | null, reason? }
 * Read-only. A link exists only for an active club membership, a live seat (connected, or reserved and not expired) and a wing that
 * has an app wing id and is not archived (a reserved seat additionally needs the wing to be open).
 */
export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  const denied = await guard(req, requestId); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
  const email = normEmail(b?.email); if (!email) return fail(req, 400, "bad_request", "Invalid field: email", requestId);
  if (b?.proof !== undefined && !validProof(b.proof)) return fail(req, 400, "bad_request", "Invalid field: proof", requestId);
  const now = nowIso();
  const hit = await seatByEmail(email, now);
  const none = (reason: string) => json(req, 200, { link: null, reason, requestId }, requestId);
  if (!hit) return none("none");
  if (b?.proof !== undefined) {
    const t = await proofRef(b.proof).get();
    if (!proofValid(t.exists ? t.data() : null, hit.uid, hit.seat, email, now, typeof b?.appUid === "string" ? b.appUid : null)) return none("bad_proof");
  }
  if (!hit.live) return none("expired");
  if (!validWingId(String(hit.seat.wingId))) return none("none");
  if (!(await entitled(hit.uid))) return none("not_entitled");
  const ws = await wingRef(hit.seat.wingId).get();
  const w = ws.exists ? (ws.data() as any) : null;
  if (!w || w.status === "ארכיון" || !w.appWingId) return none("closed");
  if (hit.seat.status === "שמור" && w.status !== "פתוחה") return none("closed");
  return json(req, 200, { link: { clubWingId: hit.seat.wingId, appWingId: w.appWingId, wingName: w.name, seatStatus: hit.seat.status, clubUid: hit.uid }, requestId }, requestId);
}

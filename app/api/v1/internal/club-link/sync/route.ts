import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, fail } from "@/lib/server/v1/http";
import { guard, seatByAppUid } from "@/lib/server/v1/clubLink";
import { COLL, personal } from "@/lib/server/v1/store";
import { parseSyncDays, planCheckinWrite } from "@/lib/server/v1/trackingSync";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/v1/internal/club-link/sync  { appUid, days: [{ date, waterMl?, steps?, vegetablesServings? }] }   (server-to-server, secret header)
 * App -> club tracking sync (stage 2). The Wingpact backend only calls it for a user who gave explicit consent; the member is found by the
 * seat connected to that app uid (no seat -> { linked:false }, nothing written). Water is millilitres, steps are stored as source "club"
 * (lowest priority, never summed with a health source). A field is written only when the app's value changed since the last sync,
 * so club-side edits are not clobbered. An empty `days` list just reports whether the member is linked.
 */
export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  const denied = await guard(req, requestId); if (denied) return denied;
  let b: any; try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
  if (typeof b?.appUid !== "string" || !UID.test(b.appUid)) return fail(req, 400, "bad_request", "Invalid field: appUid", requestId);
  const days = parseSyncDays(b?.days); if (!days) return fail(req, 400, "bad_request", "Invalid field: days", requestId);
  const hit = await seatByAppUid(b.appUid);
  if (!hit || hit.seat.status !== "מחובר") return json(req, 200, { linked: false, written: 0, requestId }, requestId);
  getAdminApp(); const db = admin.firestore(); let written = 0;
  for (const day of days) {
    const cref = personal(hit.uid, COLL.checkins).doc(day.date);
    const changed = await db.runTransaction(async (tx) => {
      const s = await tx.get(cref); const plan = planCheckinWrite(s.exists ? s.data() : undefined, day);
      if (!plan) return false;
      const now = new Date().toISOString(), cur = s.exists ? (s.data()!.revision ?? 0) : 0;
      tx.set(cref, { ...(s.exists ? s.data() : { createdAt: now }), ...plan.fields, syncedFromApp: plan.synced, localDate: day.date, revision: cur + 1, updatedAt: now });
      return true;
    });
    if (changed) written++;
    if (day.steps !== undefined) {
      const aref = personal(hit.uid, COLL.activity).doc(`${day.date}_club`);
      const s = await aref.get();
      if (!s.exists || s.data()!.syncedFromApp !== day.steps) { await aref.set({ localDate: day.date, source: "club", steps: day.steps, syncedFromApp: day.steps, updatedAt: new Date().toISOString() }); written++; }
    }
  }
  return json(req, 200, { linked: true, written, requestId }, requestId);
}

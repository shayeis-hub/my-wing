import { admin } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, listOwn, personal } from "@/lib/server/v1/store";
import { idemId, parseMeal } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const r = await listOwn(uid, COLL.meals, "occurredAt", new URL(req.url));
    if (r.bad) return fail(req, 400, "bad_request", "Invalid cursor", requestId);
    return json(req, 200, { items: r.items, nextCursor: r.nextCursor, requestId }, requestId);
  });
}

/** Owner-only write. Works for any signed-in user (no wing, no premium needed): ownership is not an entitlement. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`v1meal:${uid}`, 120, 3600))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseMeal(body, uid);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    const idem = idemId(req.headers.get("idempotency-key"));
    const col = personal(uid, COLL.meals);
    const ref = idem ? col.doc(idem) : col.doc();
    const now = new Date().toISOString();
    const out = await admin.firestore().runTransaction(async (tx) => {
      const ex = await tx.get(ref);
      if (ex.exists) return { id: ref.id, ...ex.data(), replay: true };
      const doc = { ...p.data, occurredAt: p.data.occurredAt ?? now, revision: 1, createdAt: now, updatedAt: now };
      tx.set(ref, doc);
      return { id: ref.id, ...doc, replay: false };
    });
    return json(req, out.replay ? 200 : 201, { ...out, requestId }, requestId);
  });
}

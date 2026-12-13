import { admin } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, personal } from "@/lib/server/v1/store";
import { parseWeight } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/me/weights/{id} - upsert ONE personal weight record by a stable id (M4 step 2a dual-write).
 * The id must be legacy_w_{wingId}_{uid}_{localDate}: it is bound to the CALLER's uid and the body's date, so a user can only
 * ever write their own record for that date, and a retry (or a correction of the same day) updates the same document.
 * Weight stays personal: this writes only users/{uid}/trackWeights, never a wing projection.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!/^legacy_w_[A-Za-z0-9_-]{1,200}_\d{4}-\d{2}-\d{2}$/.test(id)) return fail(req, 400, "bad_request", "Invalid id", requestId);
    if (!(await allowRate(`v1weight:${uid}`, 60, 3600))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseWeight(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    if (!id.endsWith(`_${uid}_${p.data.localDate}`)) return fail(req, 400, "bad_request", "Id does not match the caller and date", requestId);
    const ref = personal(uid, COLL.weights).doc(id);
    const now = new Date().toISOString();
    const out = await admin.firestore().runTransaction(async (tx) => {
      const ex = await tx.get(ref);
      const prev = ex.exists ? (ex.data() as Record<string, unknown>) : null;
      const doc = { ...(prev?.migratedFrom ? { migratedFrom: prev.migratedFrom } : {}), ...p.data, occurredAt: p.data.occurredAt ?? (prev?.occurredAt as string | undefined) ?? now, createdAt: (prev?.createdAt as string | undefined) ?? now, updatedAt: now, source: "wing-dual-write" };
      tx.set(ref, doc);
      return { id, ...doc, replay: !!prev };
    });
    return json(req, out.replay ? 200 : 201, { ...out, requestId }, requestId);
  });
}

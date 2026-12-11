import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, pageLimit, personal } from "@/lib/server/v1/store";
import { DATE_RE, effectiveSteps, parseActivity } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Per-day steps. One document per (day, source), so a re-import of the same source overwrites instead of adding; across sources the highest-priority one wins (never summed). */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const url = new URL(req.url);
    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    for (const d of [from, to]) if (d && !DATE_RE.test(d)) return fail(req, 400, "bad_request", "Invalid date", requestId);
    let q: FirebaseFirestore.Query = personal(uid, COLL.activity).orderBy("localDate", "desc");
    if (from) q = q.where("localDate", ">=", from);
    if (to) q = q.where("localDate", "<=", to);
    const snap = await q.limit(pageLimit(url, 50) * 3).get();
    const days = new Map<string, Record<string, number>>();
    for (const d of snap.docs) { const x = d.data(); (days.get(x.localDate) ?? days.set(x.localDate, {}).get(x.localDate)!)[x.source] = x.steps; }
    const items = [...days.entries()].map(([localDate, bySource]) => ({ localDate, bySource, effective: effectiveSteps(bySource) })).slice(0, pageLimit(url, 50));
    return json(req, 200, { items, requestId }, requestId);
  });
}

export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseActivity(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    const ref = personal(uid, COLL.activity).doc(`${p.data.localDate}_${p.data.source}`);
    const doc = { ...p.data, updatedAt: new Date().toISOString() };
    await ref.set(doc);
    return json(req, 200, { id: ref.id, ...doc, requestId }, requestId);
  });
}

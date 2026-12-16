import { fail, preflight } from "@/lib/server/v1/http";
import { listJson, withWing, projectSteps } from "@/lib/server/v1/appShare";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Consent-filtered read of wings/{id}/steps (see lib/server/v1/appShare.ts). Writes stay with the client. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWing(req, params, async (c, requestId) => {
    const q = new URL(req.url).searchParams;
    const ok = (s: string | null): s is string => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");
    // Either date=YYYY-MM-DD or from/to (at most ~62 days).
    const from = q.get("date") ?? q.get("from"), to = q.get("date") ?? q.get("to");
    if (!ok(from) || !ok(to) || to < from || Date.parse(to) - Date.parse(from) > 62 * 86_400_000) return fail(req, 400, "bad_request", "date or from/to (YYYY-MM-DD, max 62 days) required", requestId);
    const snap = await c.db.collection(`wings/${c.wingId}/steps`).where("date", ">=", from).where("date", "<=", to).get();
    return listJson(req, snap.docs.map((d) => projectSteps(c, d.id, d.data())).filter(Boolean) as unknown[], requestId);
  });
}

import { fail, preflight } from "@/lib/server/v1/http";
import { listJson, withWing, projectSteps } from "@/lib/server/v1/appShare";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Consent-filtered read of wings/{id}/steps (see lib/server/v1/appShare.ts). Writes stay with the client. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWing(req, params, async (c, requestId) => {
    const date = new URL(req.url).searchParams.get("date") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(req, 400, "bad_request", "date=YYYY-MM-DD required", requestId);
    const snap = await c.db.collection(`wings/${c.wingId}/steps`).where("date", "==", date).get();
    return listJson(req, snap.docs.map((d) => projectSteps(c, d.id, d.data())).filter(Boolean) as unknown[], requestId);
  });
}

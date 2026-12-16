import { fail, preflight } from "@/lib/server/v1/http";
import { listJson, withWing, projectCheckin } from "@/lib/server/v1/appShare";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Consent-filtered read of wings/{id}/checkins (see lib/server/v1/appShare.ts). Writes stay with the client. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWing(req, params, async (c, requestId) => {
    const date = new URL(req.url).searchParams.get("date") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(req, 400, "bad_request", "date=YYYY-MM-DD required", requestId);
    const snap = await c.db.collection(`wings/${c.wingId}/checkins`).where("date", "==", date).get();
    return listJson(req, snap.docs.map((d) => projectCheckin(c, d.id, d.data())).filter(Boolean) as unknown[], requestId);
  });
}

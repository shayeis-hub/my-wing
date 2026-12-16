import { preflight } from "@/lib/server/v1/http";
import { listJson, withWing, projectMeal } from "@/lib/server/v1/appShare";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Consent-filtered read of wings/{id}/meals (see lib/server/v1/appShare.ts). Writes stay with the client. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWing(req, params, async (c, requestId) => {
    const n = Math.min(Math.max(parseInt(new URL(req.url).searchParams.get("limit") ?? "", 10) || 50, 1), 200);
    const snap = await c.db.collection(`wings/${c.wingId}/meals`).orderBy("createdAt", "desc").limit(n).get();
    return listJson(req, snap.docs.map((d) => projectMeal(c, d.id, d.data())).filter(Boolean) as unknown[], requestId);
  });
}

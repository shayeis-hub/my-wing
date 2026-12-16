import { preflight } from "@/lib/server/v1/http";
import { listJson, withWing, projectMember } from "@/lib/server/v1/appShare";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** Consent-filtered read of wings/{id}/members (see lib/server/v1/appShare.ts). Writes stay with the client. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWing(req, params, async (c, requestId) => {
    return listJson(req, c.memberIds.map((m) => projectMember(c, m)), requestId);
  });
}

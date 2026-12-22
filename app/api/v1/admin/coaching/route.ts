import { json, preflight, sinceParam } from "@/lib/server/v1/http";
import { withAdmin } from "@/lib/server/v1/content";
import { adminList } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/coaching - conversation STATUS list for staff (mode, pending human requests). No message text. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => json(req, 200, { ...(await adminList(sinceParam(req))), requestId }, requestId));
}

import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { memberView, readMembership } from "@/lib/server/v1/membership";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/membership - the caller's own membership state. Read only; no price, billing details or history. */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const { doc, access } = await readMembership(uid);
    return json(req, 200, { ...memberView(doc, access), requestId }, requestId);
  });
}

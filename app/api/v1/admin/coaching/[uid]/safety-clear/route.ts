import { json, preflight } from "@/lib/server/v1/http";
import { withAdmin } from "@/lib/server/v1/content";
import { clearSafety } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST - staff remove the safety flag (handled, or a false detection). */
export async function POST(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  return withAdmin(req, async (adminUid, requestId) => json(req, 200, { cleared: await clearSafety((await ctx.params).uid, adminUid), requestId }, requestId));
}

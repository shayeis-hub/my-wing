import { getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid, validId } from "@/lib/server/v1/content";
import { challengeRef, memberChallengeView, participationRef } from "@/lib/server/v1/challenges";
import { jerusalemDate } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    getAdminApp();
    const [cs, ps] = await Promise.all([challengeRef(id).get(), participationRef(uid, id).get()]);
    const c = cs.exists ? (cs.data() as any) : null;
    const p = ps.exists ? ps.data() : null;
    if (!c || c.status === "טיוטה" || (c.status !== "פורסם" && !p)) return fail(req, 404, "not_found", "Not found", requestId);
    const now = Date.now();
    return json(req, 200, { ...(await memberChallengeView(uid, await isAdminUid(uid), id, c, p, jerusalemDate(now), now)), requestId }, requestId);
  });
}

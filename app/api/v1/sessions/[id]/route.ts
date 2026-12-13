import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid, validId } from "@/lib/server/v1/content";
import { attendeesOf, memberView, sessionRef } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/sessions/{id} - one published session (404 for drafts and for other people's cancelled sessions). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const snap = await sessionRef(id).get();
    const s = snap.exists ? (snap.data() as any) : null;
    if (!s || (s.status !== "פורסם" && !(s.status === "בוטל" && attendeesOf(s).includes(uid)))) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { ...(await memberView(uid, await isAdminUid(uid), id, s, Date.now())), requestId }, requestId);
  });
}

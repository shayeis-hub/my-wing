import { getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { listInbox, markRead } from "@/lib/server/v1/inbox";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST /api/v1/me/inbox/read { ids: string[] (max 50) } or { all: true } - marks the caller's own updates as read. Idempotent. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    let body: any; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const all = body?.all === true;
    const ids = body?.ids;
    if (!all && !(Array.isArray(ids) && ids.length >= 1 && ids.length <= 50 && ids.every((x: unknown) => typeof x === "string" && /^[\w-]{1,160}$/.test(x)))) return fail(req, 400, "bad_request", "Provide ids (1-50) or all:true", requestId);
    if (!(await allowRate(`v1inbox:${uid}`, 120, 3600))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    const changed = await markRead(uid, all ? "all" : ids);
    return json(req, 200, { changed, ...(await listInbox(uid)), requestId }, requestId);
  });
}

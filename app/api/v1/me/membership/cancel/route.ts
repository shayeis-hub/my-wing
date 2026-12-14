import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { testGrantsAllowed } from "@/lib/server/v1/content";
import { changeMembership, memberView, readMembership } from "@/lib/server/v1/membership";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/me/membership/cancel { requested: boolean }
 * requested:true stops renewal and keeps access to the end of the paid period; false withdraws the request.
 * Not available in Production until the new entitlement model is activated (separate approval): 404 there.
 */
export async function PUT(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!testGrantsAllowed()) return fail(req, 404, "not_found", "Not found", requestId);
    let b: any; try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.requested !== "boolean") return fail(req, 400, "bad_request", "Invalid field: requested", requestId);
    if (!(await allowRate(`v1membership:${uid}`, 30, 3600))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    const r = await changeMembership(uid, { type: b.requested ? "requestCancel" : "undoCancel" }, uid);
    if (!r.ok) return fail(req, 409, r.code, "Not allowed in the current membership state", requestId);
    const { doc, access } = await readMembership(uid);
    return json(req, 200, { ...memberView(doc, access), requestId }, requestId);
  });
}

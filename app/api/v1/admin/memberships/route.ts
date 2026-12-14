import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { withAdmin } from "@/lib/server/v1/content";
import { ADMIN_LIST_LIMIT, listMemberships } from "@/lib/server/v1/membership";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * GET /api/v1/admin/memberships - every membership document with its operational state. Admin only (withAdmin, enforced here).
 * Fields: uid, state, status, source, plan, dates, cancel flag, revision. Never display names, e-mail, profile values,
 * conversation text or Wingpact data. Bounded; `truncated` says the list is partial.
 */
export async function GET(req: Request) {
  return withAdmin(req, async (by, requestId) => {
    if (!(await allowRate(`v1adminmem:${by}`, 120, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    const { items, truncated } = await listMemberships();
    const count = (s: string) => items.filter((x) => x.state === s).length;
    const summary = { total: items.length, active: items.filter((x) => x.active).length, trialing: count("trialing"), cancelPending: count("cancel_pending"), frozen: count("frozen"), expired: count("expired"), revoked: count("revoked") };
    return json(req, 200, { summary, items, truncated, limit: ADMIN_LIST_LIMIT, requestId }, requestId);
  });
}

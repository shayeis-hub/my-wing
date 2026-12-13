import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, validId } from "@/lib/server/v1/content";
import { attendeesOf, HARD_ATTENDEE_LIMIT, memberView, phaseOf, sessionRef } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/sessions/{id}/registration  { registered: boolean }   (idempotent)
 * register   : needs entitlement, a published session that has not ended, and a free place. The check and the
 *              write happen in ONE transaction on the session document, so parallel requests can neither
 *              register the same member twice nor exceed the capacity.
 * unregister : always allowed for one's own registration (also after cancellation).
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1reg:${uid}`, 20, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.registered !== "boolean") return fail(req, 400, "bad_request", "Invalid field: registered", requestId);
    getAdminApp();
    const ref = sessionRef(id);
    const adminFlag = await isAdminUid(uid);
    const pre = await ref.get();
    const preData = pre.exists ? (pre.data() as any) : null;
    if (!preData || (preData.status === "טיוטה")) return fail(req, 404, "not_found", "Not found", requestId);
    if (b.registered && !(await canAccess(uid, adminFlag, { id, access: preData.access }))) return fail(req, 403, "not_entitled", "No entitlement for this session", requestId);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.status === "טיוטה") return { notFound: true } as const;
      const ids = attendeesOf(cur);
      const has = ids.includes(uid);
      if (b.registered) {
        if (cur.status !== "פורסם") return { code: "session_cancelled", msg: "Session is cancelled" } as const;
        if (phaseOf(cur, Date.now()) === "ended") return { code: "session_ended", msg: "Session has ended" } as const;
        if (has) return { next: cur } as const;
        const cap = cur.capacity ?? HARD_ATTENDEE_LIMIT;
        if (ids.length >= Math.min(cap, HARD_ATTENDEE_LIMIT)) return { code: "session_full", msg: "No places left" } as const;
        const next = { ...cur, attendeeIds: [...ids, uid] };
        tx.set(ref, next);
        return { next } as const;
      }
      if (!has) return { next: cur } as const;
      const next = { ...cur, attendeeIds: ids.filter((x) => x !== uid) };
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("code" in out) return fail(req, 409, String(out.code), String(out.msg), requestId);
    return json(req, 200, { ...(await memberView(uid, adminFlag, id, out.next, Date.now())), requestId }, requestId);
  });
}

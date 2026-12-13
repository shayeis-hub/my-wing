import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid, canAccess, nowIso, validId } from "@/lib/server/v1/content";
import { challengeRef, memberChallengeView, participationRef, phaseOfChallenge } from "@/lib/server/v1/challenges";
import { jerusalemDate } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/challenges/{id}/participation  { joined: boolean }   (idempotent, explicit consent)
 * join  : needs entitlement and a published challenge that has not ended. The participation record is created in
 *         one transaction together with the joinedCount aggregate, so repeated or parallel joins count once.
 * leave : always allowed for the caller's own participation. It DELETES the member's progress record (and
 *         decrements the aggregate); joining again starts from zero.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1chal:${uid}`, 30, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.joined !== "boolean") return fail(req, 400, "bad_request", "Invalid field: joined", requestId);
    getAdminApp();
    const db = admin.firestore();
    const cref = challengeRef(id), pref = participationRef(uid, id);
    const adminFlag = await isAdminUid(uid);
    const pre = await cref.get();
    const preData = pre.exists ? (pre.data() as any) : null;
    if (!preData || preData.status === "טיוטה") return fail(req, 404, "not_found", "Not found", requestId);
    if (b.joined && !(await canAccess(uid, adminFlag, { id, access: preData.access }))) return fail(req, 403, "not_entitled", "No entitlement for this challenge", requestId);
    const now = Date.now(), today = jerusalemDate(now);
    const out = await db.runTransaction(async (tx) => {
      const [cs, ps] = await Promise.all([tx.get(cref), tx.get(pref)]);
      if (!cs.exists) return { notFound: true } as const;
      const c = cs.data() as any;
      if (c.status === "טיוטה") return { notFound: true } as const;
      const has = ps.exists;
      if (b.joined) {
        if (c.status !== "פורסם") return { code: "challenge_closed", msg: "Challenge is not open" } as const;
        if (phaseOfChallenge(c, today) === "ended") return { code: "challenge_ended", msg: "Challenge has ended" } as const;
        if (has) return { c, p: ps.data() } as const;
        const p = { joinedAt: nowIso(), checkins: [] as string[] };
        tx.set(pref, p);
        tx.set(cref, { ...c, joinedCount: (c.joinedCount ?? 0) + 1 });
        return { c: { ...c, joinedCount: (c.joinedCount ?? 0) + 1 }, p } as const;
      }
      if (!has) return { c, p: null } as const;
      tx.delete(pref);
      tx.set(cref, { ...c, joinedCount: Math.max(0, (c.joinedCount ?? 0) - 1) });
      return { c, p: null } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("code" in out) return fail(req, 409, String(out.code), String(out.msg), requestId);
    return json(req, 200, { ...(await memberChallengeView(uid, adminFlag, id, out.c, out.p, today, now)), requestId }, requestId);
  });
}

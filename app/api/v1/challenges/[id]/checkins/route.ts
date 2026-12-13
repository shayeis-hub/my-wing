import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid, canAccess, validId } from "@/lib/server/v1/content";
import { addDays, challengeRef, checkinsOf, dayNumber, memberChallengeView, participationRef, phaseOfChallenge, MAX_BACKFILL_DAYS } from "@/lib/server/v1/challenges";
import { jerusalemDate } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/challenges/{id}/checkins  { done: boolean, date?: "YYYY-MM-DD" }
 * Marks (or un-marks) the member's OWN daily action. "Today" is decided by the server in Asia/Jerusalem.
 * `date` may be today or yesterday only. Marking a day that is already marked answers 409 already_checked_in,
 * so one day can never be counted twice, also under parallel requests (single transaction on the participation doc).
 * Requires: joined, still entitled, challenge published, date inside the challenge window.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1chk:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.done !== "boolean") return fail(req, 400, "bad_request", "Invalid field: done", requestId);
    if (b.date !== undefined && (typeof b.date !== "string" || dayNumber(b.date) === null)) return fail(req, 400, "bad_request", "Invalid field: date", requestId);
    getAdminApp();
    const now = Date.now(), today = jerusalemDate(now);
    const date: string = b.date ?? today;
    if (date > today || date < addDays(today, -MAX_BACKFILL_DAYS)) return fail(req, 422, "date_not_allowed", "Only today or yesterday can be marked", requestId);
    const adminFlag = await isAdminUid(uid);
    const cref = challengeRef(id), pref = participationRef(uid, id);
    const pre = await cref.get();
    const preData = pre.exists ? (pre.data() as any) : null;
    if (!preData || preData.status === "טיוטה") return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await canAccess(uid, adminFlag, { id, access: preData.access }, now))) return fail(req, 403, "not_entitled", "No entitlement for this challenge", requestId);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const [cs, ps] = await Promise.all([tx.get(cref), tx.get(pref)]);
      if (!cs.exists || !ps.exists) return { code: "not_joined", msg: "Join the challenge first" } as const;
      const c = cs.data() as any;
      if (c.status !== "פורסם") return { code: "challenge_closed", msg: "Challenge is not open" } as const;
      if (date < c.startDate || date > c.endDate) return { code: "outside_challenge", msg: "Date is outside the challenge" } as const;
      if (phaseOfChallenge(c, today) === "upcoming") return { code: "not_started", msg: "Challenge has not started" } as const;
      const p = ps.data() as any;
      const list = checkinsOf(p);
      const has = list.includes(date);
      if (b.done) {
        if (has) return { code: "already_checked_in", msg: "This day is already marked" } as const;
        const next = { ...p, checkins: [...list, date].sort() };
        tx.set(pref, next);
        return { c, p: next } as const;
      }
      if (!has) return { c, p } as const;
      const next = { ...p, checkins: list.filter((d) => d !== date) };
      tx.set(pref, next);
      return { c, p: next } as const;
    });
    if ("code" in out) return fail(req, out.code === "already_checked_in" ? 409 : out.code === "not_joined" ? 403 : 409, String(out.code), String(out.msg), requestId);
    return json(req, 200, { ...(await memberChallengeView(uid, adminFlag, id, out.c, out.p, today, now)), requestId }, requestId);
  });
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { audit, nowIso, validId, withAdmin } from "@/lib/server/v1/content";
import { adminChallengeView, challengeRef, parseChallenge } from "@/lib/server/v1/challenges";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (_uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const s = await challengeRef(id).get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { ...adminChallengeView(id, s.data()), requestId }, requestId);
  });
}

const LOCKED_AFTER_JOIN = ["startDate", "endDate", "dailyAction", "targetDays"] as const;

/** PUT /api/v1/admin/challenges/{id}  { ...fields, revision }  Once members joined, the schedule and the daily action are locked. */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1challenges:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (!Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: revision", requestId);
    const p = parseChallenge(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = challengeRef(id);
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      if (cur.status === "ארכיון") return { state: "an archived challenge cannot be edited" } as const;
      if ((cur.joinedCount ?? 0) > 0) {
        const bad = LOCKED_AFTER_JOIN.find((k) => (p.v as any)[k] !== cur[k]);
        if (bad) return { locked: bad } as const;
      }
      const next = { ...cur, ...p.v, revision: cur.revision + 1, updatedAt: nowIso() };
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    if ("state" in out) return fail(req, 409, "invalid_state", String(out.state), requestId);
    if ("locked" in out) return fail(req, 422, "locked_after_join", `Field is locked after members joined: ${String(out.locked)}`, requestId);
    await audit(db, uid, "challenge.update", { challengeId: id }, requestId);
    return json(req, 200, { ...adminChallengeView(id, out.next), requestId }, requestId);
  });
}

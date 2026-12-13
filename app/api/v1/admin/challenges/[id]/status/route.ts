import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { audit, nowIso, validId, withAdmin } from "@/lib/server/v1/content";
import { adminChallengeView, challengePublishProblem, challengeRef, parseChallenge } from "@/lib/server/v1/challenges";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/admin/challenges/{id}/status  { action, revision }
 * publish   : draft -> published (validated)
 * unpublish : published -> draft, only while nobody joined
 * close     : published -> closed (no new joiners, no new check-ins; members keep seeing their own progress)
 * reopen    : closed -> published
 * archive   : draft or closed -> archived (final; still visible to members who joined)
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1challenges:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const action = body?.action;
    if (!["publish", "unpublish", "close", "reopen", "archive"].includes(action) || !Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: action or revision", requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = challengeRef(id);
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const now = nowIso();
      const bump = { revision: cur.revision + 1, updatedAt: now };
      let next: any;
      if (action === "publish") {
        if (cur.status !== "טיוטה") return { state: "only a draft can be published" } as const;
        const p = parseChallenge(cur);
        if (!p.ok) return { invalid: p.reason } as const;
        const problem = challengePublishProblem(p.v);
        if (problem) return { invalid: problem } as const;
        next = { ...cur, status: "פורסם", publishedAt: now, ...bump };
      } else if (action === "unpublish") {
        if (cur.status !== "פורסם") return { state: "only a published challenge can be unpublished" } as const;
        if ((cur.joinedCount ?? 0) > 0) return { state: "members joined; close the challenge instead" } as const;
        next = { ...cur, status: "טיוטה", publishedAt: null, ...bump };
      } else if (action === "close") {
        if (cur.status !== "פורסם") return { state: "only a published challenge can be closed" } as const;
        next = { ...cur, status: "סגור", closedAt: now, ...bump };
      } else if (action === "reopen") {
        if (cur.status !== "סגור") return { state: "only a closed challenge can be reopened" } as const;
        next = { ...cur, status: "פורסם", closedAt: null, ...bump };
      } else {
        if (cur.status !== "טיוטה" && cur.status !== "סגור") return { state: "close the challenge before archiving it" } as const;
        next = { ...cur, status: "ארכיון", archivedAt: now, ...bump };
      }
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    if ("state" in out) return fail(req, 409, "invalid_state", String(out.state), requestId);
    if ("invalid" in out) return fail(req, 422, "not_publishable", String(out.invalid), requestId);
    await audit(db, uid, `challenge.${action}`, { challengeId: id }, requestId);
    return json(req, 200, { ...adminChallengeView(id, out.next), requestId }, requestId);
  });
}

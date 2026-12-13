import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, nowIso, validId, withAdmin } from "@/lib/server/v1/content";
import { adminView, attendeesOf, parseSession, sessionPublishProblem, sessionRef } from "@/lib/server/v1/sessions";
import { notifySessionChange } from "@/lib/server/v1/inbox";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/admin/sessions/{id}/status  { action: "publish" | "unpublish" | "cancel", revision }
 * publish   : draft or cancelled -> published (validated). Registrations of a restored session are kept.
 * unpublish : published -> draft, only while nobody is registered (otherwise cancel instead).
 * cancel    : published -> cancelled. Registered members still see it as cancelled; new registration is closed.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1sessions:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const action = body?.action;
    if (!["publish", "unpublish", "cancel"].includes(action) || !Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: action or revision", requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = sessionRef(id);
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const now = nowIso();
      let next: any;
      if (action === "publish") {
        if (cur.status === "פורסם") return { state: "already published" } as const;
        const p = parseSession(cur);
        if (!p.ok) return { invalid: p.reason } as const;
        const problem = sessionPublishProblem(p.v);
        if (problem) return { invalid: problem } as const;
        next = { ...cur, status: "פורסם", publishedAt: cur.publishedAt ?? now, revision: cur.revision + 1, updatedAt: now };
      } else if (action === "unpublish") {
        if (cur.status !== "פורסם") return { state: "only a published session can be unpublished" } as const;
        if (attendeesOf(cur).length) return { state: "members are registered; cancel the session instead" } as const;
        next = { ...cur, status: "טיוטה", publishedAt: null, revision: cur.revision + 1, updatedAt: now };
      } else {
        if (cur.status !== "פורסם") return { state: "only a published session can be cancelled" } as const;
        next = { ...cur, status: "בוטל", cancelledAt: now, revision: cur.revision + 1, updatedAt: now };
      }
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    if ("state" in out) return fail(req, 409, "invalid_state", String(out.state), requestId);
    if ("invalid" in out) return fail(req, 422, "not_publishable", String(out.invalid), requestId);
    await audit(db, uid, `session.${action}`, { sessionId: id }, requestId);
    if (action === "cancel") await notifySessionChange("session_cancelled", id, String(out.next.title ?? ""), out.next.revision, attendeesOf(out.next));
    return json(req, 200, { ...adminView(id, out.next), requestId }, requestId);
  });
}

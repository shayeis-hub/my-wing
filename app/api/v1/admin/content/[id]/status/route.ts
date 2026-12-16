import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { adminView, audit, itemRef, publishProblem, publishedRef, validId, withAdmin, nowIso, parseContent } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/admin/content/{id}/status  { action: "publish" | "unpublish" | "archive", revision }
 * publish   : validates, then copies the working copy into contentPublished/{id} (the only member-readable data).
 * unpublish : removes the snapshot, item goes back to draft.   archive : removes the snapshot, item is archived.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1content:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const action = body?.action;
    if (!["publish", "unpublish", "archive"].includes(action) || !Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: action or revision", requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = itemRef(id), pref = publishedRef(id);
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const now = nowIso();
      if (action === "publish") {
        const p = parseContent(cur); // re-validate what is stored, never trust it blindly
        if (!p.ok) return { invalid: p.reason } as const;
        const problem = publishProblem(p.v);
        if (problem) return { invalid: problem } as const;
        tx.set(pref, { ...p.v, ...(cur.cover ? { cover: cur.cover } : {}), publishedAt: now, sourceRevision: cur.revision });
        const next = { ...cur, status: "פורסם", pendingChanges: false, publishedAt: now, revision: cur.revision + 1, updatedAt: now };
        tx.set(ref, next);
        return { next } as const;
      }
      tx.delete(pref);
      const next = { ...cur, status: action === "archive" ? "ארכיון" : "טיוטה", pendingChanges: false, publishedAt: null, revision: cur.revision + 1, updatedAt: now };
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    if ("invalid" in out) return fail(req, 422, "not_publishable", String(out.invalid), requestId);
    await audit(db, uid, action, { contentId: id }, requestId);
    return json(req, 200, { ...(await adminView(id, out.next)), requestId }, requestId);
  });
}

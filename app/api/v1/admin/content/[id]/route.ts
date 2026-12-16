import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { adminView, itemRef, parseContent, validId, withAdmin, nowIso } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return withAdmin(req, async (_uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const s = await itemRef(id).get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { ...(await adminView(id, s.data() as object)), requestId }, requestId);
  });
}

/** PUT /api/v1/admin/content/{id} - save the working copy. Needs the revision the editor loaded (409 otherwise). Never touches what members see. */
export async function PUT(req: Request, ctx: Ctx) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1content:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (!Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: revision", requestId);
    const p = parseContent(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const ref = itemRef(id);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const next: any = { ...cur, ...p.v, revision: cur.revision + 1, updatedAt: nowIso(), pendingChanges: cur.status === "פורסם" };
      if (!p.v.book) delete next.book;
      tx.set(ref, next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    return json(req, 200, { ...(await adminView(id, out.next)), requestId }, requestId);
  });
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, nowIso, publishedRef, validId, LIMITS } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ courseId: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return withAuth(req, async (uid, requestId) => {
    const { courseId } = await ctx.params;
    if (!validId(courseId)) return fail(req, 404, "not_found", "Not found", requestId);
    getAdminApp();
    const s = await admin.firestore().doc(`users/${uid}/courseProgress/${courseId}`).get();
    return json(req, 200, { courseId, completed: [], lastLessonId: null, revision: 0, ...(s.exists ? (s.data() as object) : {}), requestId }, requestId);
  });
}

/**
 * PUT /api/v1/me/course-progress/{courseId}  { completed: string[], lastLessonId?: string, revision }
 * Owner only (uid from the token). The course must be published and readable by the caller; ids that are not lessons of
 * the CURRENT published course are dropped, so deleted lessons never linger. 409 on revision mismatch (client re-reads, re-applies, retries).
 */
export async function PUT(req: Request, ctx: Ctx) {
  return withAuth(req, async (uid, requestId) => {
    const { courseId } = await ctx.params;
    if (!validId(courseId)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1progress:${uid}`, 120, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (!Number.isInteger(body?.revision) || !Array.isArray(body?.completed) || body.completed.length > LIMITS.lessons || !body.completed.every((x: unknown) => typeof x === "string"))
      return fail(req, 400, "bad_request", "Invalid field: completed or revision", requestId);
    if (body.lastLessonId !== undefined && body.lastLessonId !== null && typeof body.lastLessonId !== "string") return fail(req, 400, "bad_request", "Invalid field: lastLessonId", requestId);
    const pub = await publishedRef(courseId).get();
    const c = pub.exists ? (pub.data() as any) : null;
    if (!c || c.kind !== "קורס" || !(await canAccess(uid, await isAdminUid(uid), { id: courseId, access: c.access }))) return fail(req, 404, "not_found", "Not found", requestId);
    const valid = new Set<string>((c.lessonItems ?? []).map((l: any) => l.id));
    const completed = [...new Set<string>(body.completed)].filter((x) => valid.has(x));
    const last = typeof body.lastLessonId === "string" && valid.has(body.lastLessonId) ? body.lastLessonId : null;
    getAdminApp();
    const ref = admin.firestore().doc(`users/${uid}/courseProgress/${courseId}`);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      const cur = s.exists ? (s.data() as any) : { revision: 0 };
      if ((cur.revision ?? 0) !== body.revision) return { conflict: cur } as const;
      const next = { completed, lastLessonId: last, revision: (cur.revision ?? 0) + 1, updatedAt: nowIso() };
      tx.set(ref, next);
      return { next } as const;
    });
    if ("conflict" in out) return json(req, 409, { code: "revision_conflict", message: "Re-read and retry", current: { completed: out.conflict.completed ?? [], lastLessonId: out.conflict.lastLessonId ?? null, revision: out.conflict.revision ?? 0 }, requestId }, requestId);
    return json(req, 200, { courseId, ...out.next, requestId }, requestId);
  });
}

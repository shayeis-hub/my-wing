import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, nowIso, withAdmin } from "@/lib/server/v1/content";
import { adminWingView, countsOf, parseWing, validWingId, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (_uid, requestId) => {
    const { id } = await ctx.params;
    if (!validWingId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const s = await wingRef(id).get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    return json(req, 200, { ...adminWingView(id, s.data(), nowIso()), requestId }, requestId);
  });
}

/** PUT /api/v1/admin/club-wings/{id} - edit (revision required). Archived wings are final; capacity cannot drop below the current members. */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validWingId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1clubwings:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (!Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: revision", requestId);
    const p = parseWing(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const db = admin.firestore();
    const now = nowIso();
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(wingRef(id));
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      if (cur.status === "ארכיון") return { state: "archived wing cannot be edited" } as const;
      if (p.v.capacity < countsOf(cur, now).memberCount) return { state: "capacity below current members" } as const;
      if (cur.status === "פתוחה" && !p.v.appWingId) return { state: "appWingId required while open" } as const;
      const next = { ...cur, ...p.v, revision: cur.revision + 1, updatedAt: now };
      tx.set(wingRef(id), next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", "Edited elsewhere; reload", requestId);
    if ("state" in out) return fail(req, 422, "invalid_state", String(out.state), requestId);
    await audit(db, uid, "club_wing_update", { id }, requestId);
    return json(req, 200, { ...adminWingView(id, out.next, now), requestId }, requestId);
  });
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { nowIso, validId, withAdmin } from "@/lib/server/v1/content";
import { adminView, attendeesOf, parseSession, sessionRef } from "@/lib/server/v1/sessions";
import { materialChange, notifySessionChange } from "@/lib/server/v1/inbox";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/admin/sessions/{id} - the session plus its attendees (uid + display name; admin only). */
export async function GET(req: Request, ctx: Ctx) {
  return withAdmin(req, async (_uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    const s = await sessionRef(id).get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    const data = s.data() as any;
    const ids = attendeesOf(data);
    const db = admin.firestore();
    const names = await Promise.all(ids.map(async (u) => { const d = await db.doc(`users/${u}`).get(); return { uid: u, name: (d.data() as any)?.displayName ?? "" }; }));
    return json(req, 200, { ...adminView(id, data), attendees: names, requestId }, requestId);
  });
}

/** PUT /api/v1/admin/sessions/{id} - edit fields. Needs the loaded revision (409 otherwise). Status is not changed here. */
export async function PUT(req: Request, ctx: Ctx) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1sessions:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (!Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: revision", requestId);
    const p = parseSession(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const ref = sessionRef(id);
    const out = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const count = attendeesOf(cur).length;
      if (p.v.capacity !== null && p.v.capacity < count) return { tooSmall: count } as const;
      if (cur.status === "פורסם" && !p.v.description.trim()) return { invalid: "description required while published" } as const;
      const next = { ...cur, ...p.v, revision: cur.revision + 1, updatedAt: nowIso() };
      tx.set(ref, next);
      return { next, before: cur } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", `Current revision is ${out.conflict}`, requestId);
    if ("tooSmall" in out) return fail(req, 422, "capacity_below_registered", `${out.tooSmall} members are already registered`, requestId);
    if ("invalid" in out) return fail(req, 422, "not_publishable", String(out.invalid), requestId);
    // Members registered for a PUBLISHED session hear about a material change (time, duration, link). Best effort, after the commit.
    if (out.next.status === "פורסם" && materialChange(out.before, out.next)) await notifySessionChange("session_changed", id, String(out.next.title ?? ""), out.next.revision, attendeesOf(out.next));
    return json(req, 200, { ...adminView(id, out.next), requestId }, requestId);
  });
}

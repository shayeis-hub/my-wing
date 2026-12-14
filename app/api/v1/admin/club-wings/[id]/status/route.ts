import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, nowIso, withAdmin } from "@/lib/server/v1/content";
import { wingpactConfigured, wingpactCreateWing } from "@/lib/server/clubLinkClient";
import { adminWingView, countsOf, parseWing, validWingId, wingPublishProblem, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/admin/club-wings/{id}/status  { action, revision }
 * publish : draft -> open (validated, needs appWingId)      close  : open -> closed (no new joiners; existing members stay)
 * reopen  : closed -> open                                  archive: draft, or closed with nobody in it -> archived (final)
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validWingId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1clubwings:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: any;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const action = body?.action;
    if (!["publish", "close", "reopen", "archive"].includes(action) || !Number.isInteger(body?.revision)) return fail(req, 400, "bad_request", "Invalid field: action or revision", requestId);
    getAdminApp();
    const db = admin.firestore();
    const now = nowIso();
    // Publishing opens the matching app wing automatically when the Wingpact side is configured and no app wing id was typed.
    let createdAppWingId: string | null = null;
    if (action === "publish" && wingpactConfigured()) {
      const pre = await wingRef(id).get();
      const pd = pre.exists ? (pre.data() as any) : null;
      if (pd && pd.status === "טיוטה" && !pd.appWingId) {
        const r = await wingpactCreateWing(id, String(pd.name ?? ""));
        const got = r && r.ok ? r.json?.appWingId : null;
        if (typeof got !== "string" || !got) return fail(req, 502, "app_wing_failed", "Could not open the wing in the app; the wing stays a draft", requestId);
        createdAppWingId = got;
      }
    }
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(wingRef(id));
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (createdAppWingId && !cur.appWingId) cur.appWingId = createdAppWingId;
      if (cur.revision !== body.revision) return { conflict: cur.revision } as const;
      const bump = { revision: cur.revision + 1, updatedAt: now };
      let next: any;
      if (action === "publish") {
        if (cur.status !== "טיוטה") return { state: "only a draft can be published" } as const;
        const p = parseWing(cur);
        if (!p.ok) return { invalid: p.reason } as const;
        const problem = wingPublishProblem(p.v);
        if (problem) return { invalid: problem } as const;
        next = { ...cur, status: "פתוחה", publishedAt: now, ...bump };
      } else if (action === "close") {
        if (cur.status !== "פתוחה") return { state: "only an open wing can be closed" } as const;
        next = { ...cur, status: "סגורה", ...bump };
      } else if (action === "reopen") {
        if (cur.status !== "סגורה") return { state: "only a closed wing can be reopened" } as const;
        next = { ...cur, status: "פתוחה", ...bump };
      } else {
        if (cur.status === "ארכיון") return { state: "already archived" } as const;
        if (cur.status === "פתוחה") return { state: "close the wing first" } as const;
        if (countsOf(cur, now).memberCount > 0) return { state: "wing still has members" } as const;
        next = { ...cur, status: "ארכיון", ...bump };
      }
      tx.set(wingRef(id), next);
      return { next } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("conflict" in out) return fail(req, 409, "revision_conflict", "Edited elsewhere; reload", requestId);
    if ("invalid" in out) return fail(req, 422, "invalid", `Cannot publish: ${out.invalid}`, requestId);
    if ("state" in out) return fail(req, 422, "invalid_state", String(out.state), requestId);
    await audit(db, uid, `club_wing_${action}`, { id }, requestId);
    return json(req, 200, { ...adminWingView(id, out.next, now), requestId }, requestId);
  });
}

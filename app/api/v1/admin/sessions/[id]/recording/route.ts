import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, itemRef, nowIso, parseContent, publishedRef, publishProblem, validId, withAdmin } from "@/lib/server/v1/content";
import { phaseOf, sessionRef } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
const SAFE_URL = /^https?:\/\/[^\s<>"')]{1,500}$/i;

/**
 * POST /api/v1/admin/sessions/{id}/recording  { url, title?, summary? }
 * Adds (or updates) the recording as an ordinary library item (kind "הקלטה", same access as the session),
 * published at once, and links the session to it. There is no parallel content track: the item is edited
 * and archived through the normal content endpoints. Only after the session has started.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1sessions:${uid}`, 30, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const url = typeof b?.url === "string" ? b.url.trim() : "";
    if (!SAFE_URL.test(url)) return fail(req, 400, "bad_request", "Invalid field: url", requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = sessionRef(id);
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { notFound: true } as const;
      const cur = s.data() as any;
      if (cur.status === "טיוטה") return { state: "publish the session first" } as const;
      if (phaseOf(cur, Date.now()) === "upcoming") return { state: "a recording can be added once the session has started" } as const;
      const cid: string = cur.recordingContentId || db.collection("contentItems").doc().id;
      const prev = await tx.get(itemRef(cid));
      const title = (typeof b.title === "string" && b.title.trim()) || `הקלטה: ${cur.title}`;
      const summary = (typeof b.summary === "string" && b.summary.trim()) || `הקלטת המפגש מתאריך ${cur.date}`;
      const body = `## ${title}\n\n[צפייה בהקלטה](${url})\n\n${cur.description || ""}`.trim();
      const p = parseContent({ title, kind: "הקלטה", topic: "אחר", access: cur.access, price: cur.price, summary, body, source: "", lessonItems: [] });
      if (!p.ok) return { invalid: p.reason } as const;
      const problem = publishProblem(p.v);
      if (problem) return { invalid: problem } as const;
      const now = nowIso();
      const prevData = prev.exists ? (prev.data() as any) : null;
      const revision = (prevData?.revision ?? 0) + 1;
      tx.set(itemRef(cid), { ...(prevData ?? { createdAt: now, createdBy: uid }), ...p.v, status: "פורסם", pendingChanges: false, publishedAt: now, revision, updatedAt: now, sessionId: id });
      tx.set(publishedRef(cid), { ...p.v, publishedAt: now, sourceRevision: revision });
      tx.set(ref, { ...cur, recordingContentId: cid, revision: cur.revision + 1, updatedAt: now });
      return { cid } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("state" in out) return fail(req, 409, "invalid_state", String(out.state), requestId);
    if ("invalid" in out) return fail(req, 422, "not_publishable", String(out.invalid), requestId);
    await audit(db, uid, "session.recording", { sessionId: id, contentId: out.cid }, requestId);
    return json(req, 200, { sessionId: id, contentId: out.cid, requestId }, requestId);
  });
}

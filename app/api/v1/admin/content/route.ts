import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { adminView, parseContent, withAdmin, nowIso, lessonCount, totalMinutes } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/content - every working copy (drafts, published, archived). Admin only. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection("contentItems").limit(500).get();
    const items = snap.docs.map((d) => {
      const c = d.data() as any;
      return { id: d.id, title: c.title, kind: c.kind, topic: c.topic, access: c.access, price: c.price, summary: c.summary, status: c.status, pendingChanges: !!c.pendingChanges, revision: c.revision, lessonCount: lessonCount(c), totalMinutes: totalMinutes(c), updatedAt: c.updatedAt ?? null, publishedAt: c.publishedAt ?? null };
    });
    return json(req, 200, { items, requestId }, requestId);
  });
}

/** POST /api/v1/admin/content - create a draft. */
export async function POST(req: Request) {
  return withAdmin(req, async (uid, requestId) => {
    if (!(await allowRate(`v1content:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseContent(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const ref = admin.firestore().collection("contentItems").doc();
    const now = nowIso();
    const doc = { ...p.v, status: "טיוטה", pendingChanges: false, revision: 1, createdAt: now, updatedAt: now, createdBy: uid, publishedAt: null };
    await ref.set(doc);
    return json(req, 201, { ...(await adminView(ref.id, doc)), requestId }, requestId);
  });
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, preflight, withAuth } from "@/lib/server/v1/http";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/watched - the caller's own watched recordings (ids and first-watched time). Never another member's. */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection(`users/${uid}/watchedRecordings`).limit(500).get();
    const items = snap.docs.map((d) => ({ contentId: d.id, watchedAt: (d.data() as { watchedAt?: string }).watchedAt ?? null }));
    return json(req, 200, { items, count: items.length, requestId }, requestId);
  });
}

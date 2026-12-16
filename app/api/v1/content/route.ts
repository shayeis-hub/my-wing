import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, memberSummary } from "@/lib/server/v1/content";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/content - published items the CALLER may read (access decided here). Drafts and locked items are never listed. */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    const snap = await admin.firestore().collection("contentPublished").limit(500).get();
    const items: Awaited<ReturnType<typeof memberSummary>>[] = [];
    for (const d of snap.docs) {
      const c = d.data() as any;
      if (await canAccess(uid, adminFlag, { id: d.id, access: c.access })) items.push(await memberSummary(d.id, c));
    }
    items.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
    return json(req, 200, { items, requestId }, requestId);
  });
}

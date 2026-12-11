import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, preflight, withAuth } from "@/lib/server/v1/http";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/me/course-progress - the caller's own progress for every course (ids only). */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection(`users/${uid}/courseProgress`).limit(500).get();
    const items = snap.docs.map((d) => ({ courseId: d.id, ...(d.data() as object) }));
    return json(req, 200, { items, requestId }, requestId);
  });
}

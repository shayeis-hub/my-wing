import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, preflight } from "@/lib/server/v1/http";
import { withAdmin } from "@/lib/server/v1/content";
import { adminRow } from "@/lib/server/v1/onboarding";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/onboarding - per-member journey STATUS (step flags, counts, timestamps). Never profile values. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection("clubOnboarding").limit(1000).get();
    const items = snap.docs.map((d) => adminRow(d.id, d.data())).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const summary = { inProgress: items.filter((x) => x.status === "in_progress").length, completed: items.filter((x) => x.status === "completed").length };
    return json(req, 200, { summary, items, requestId }, requestId);
  });
}

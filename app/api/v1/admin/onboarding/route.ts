import { admin, getAdminApp } from "@/lib/firebase/admin";
import { json, preflight } from "@/lib/server/v1/http";
import { listActiveMemberUids, withAdmin } from "@/lib/server/v1/content";
import { adminRow } from "@/lib/server/v1/onboarding";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * GET /api/v1/admin/onboarding - roster of ENTITLED members (active membership grant) with their journey STATUS.
 * Members who have not started appear as not_started. Operational fields only: uid, display name, status, counts,
 * completion date. Never profile values, sharing preferences or wing data. Admin only (withAdmin), enforced here.
 */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const db = admin.firestore();
    const { uids, truncated } = await listActiveMemberUids();
    const items = await Promise.all(uids.map(async (uid) => {
      const mirror = await db.doc(`clubOnboarding/${uid}`).get();
      if (mirror.exists) return adminRow(uid, mirror.data());
      const u = await db.doc(`users/${uid}`).get();
      const dn = u.exists ? (u.data() as { displayName?: string }).displayName : undefined;
      return adminRow(uid, { displayName: typeof dn === "string" ? dn : null, parts: [], startedAt: null, completedAt: null, updatedAt: null });
    }));
    const order: Record<string, number> = { in_progress: 0, not_started: 1, completed: 2 };
    items.sort((a, b) => order[a.status] - order[b.status] || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const count = (s: string) => items.filter((x) => x.status === s).length;
    const summary = { total: items.length, notStarted: count("not_started"), inProgress: count("in_progress"), completed: count("completed") };
    return json(req, 200, { summary, items, truncated, requestId }, requestId);
  });
}

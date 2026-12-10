import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, personal } from "@/lib/server/v1/store";
import { effectiveSteps, memberKey, projectMeal } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
const MAX_MEMBERS = 30;

/**
 * Group view, computed at READ time from each CURRENT member's personal data:
 *  - requester must be a current member (checked server-side, same answer for "no such wing");
 *  - a member's data appears only if THEY currently consent (clubPrefs.sharing), so revoking takes effect
 *    immediately and there are no stored copies to clean up; leaving a wing removes the member from the view;
 *  - only allow-listed fields; weight, mood, notes, macros and media never appear;
 *  - the uid of other members is never returned (opaque per-wing memberKey).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await params;
    if (!/^[\w-]{1,64}$/.test(id)) return fail(req, 403, "forbidden", "Not a member", requestId);
    getAdminApp();
    const db = admin.firestore();
    const wing = await db.doc(`wings/${id}`).get();
    const memberIds: string[] = wing.exists && Array.isArray(wing.data()?.memberIds) ? wing.data()!.memberIds : [];
    if (!memberIds.includes(uid)) return fail(req, 403, "forbidden", "Not a member", requestId);

    const names = new Map<string, string>(((wing.data()?.members ?? []) as { uid: string; displayName?: string }[]).map((m) => [m.uid, m.displayName ?? ""]));
    const today = new Date().toISOString().slice(0, 10);
    const week = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);
    const meals: Record<string, unknown>[] = [];
    const progress: Record<string, unknown>[] = [];

    for (const m of memberIds.slice(0, MAX_MEMBERS)) {
      const prefs = (await db.doc(`users/${m}/clubPrefs/main`).get()).data()?.sharing ?? {};
      const key = memberKey(id, m);
      const author = m === uid || prefs.shareName === true ? names.get(m) || null : null;
      if (prefs.shareMeals === true || m === uid) {
        const snap = await personal(m, COLL.meals).orderBy("occurredAt", "desc").limit(10).get();
        for (const d of snap.docs) meals.push({ memberKey: key, mine: m === uid, author, occurredAt: d.get("occurredAt"), ...projectMeal(d.data()) });
      }
      if (prefs.shareProgress === true || m === uid) {
        const ci = await personal(m, COLL.checkins).where("localDate", ">=", week).get();
        const act = await personal(m, COLL.activity).where("localDate", "==", today).get();
        const by: Record<string, number> = {};
        act.docs.forEach((d) => { by[d.get("source")] = d.get("steps"); });
        progress.push({ memberKey: key, mine: m === uid, author, checkinDaysLast7: ci.size, stepsToday: effectiveSteps(by)?.steps ?? null });
      }
    }
    meals.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
    return json(req, 200, { meals: meals.slice(0, 50), progress, requestId }, requestId);
  });
}

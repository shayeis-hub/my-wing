import { admin, getAdminApp } from "@/lib/firebase/admin";
import { signPath } from "@/lib/server/media";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, personal } from "@/lib/server/v1/store";
import { effectiveSteps, memberKey, projectMeal } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
const MAX_MEMBERS = 30;
const MEALS_PER_MEMBER = 5;
/** Shared meal photos are short-lived signed URLs: after a member revokes, an already issued URL dies within this window and no new one is issued. */
export const PHOTO_URL_TTL_SECONDS = 300;

/**
 * Group view, computed at READ time from each CURRENT member's personal data:
 *  - requester must be a current member (checked server-side, same answer for "no such wing");
 *  - a member's data appears only if THEY currently consent (clubPrefs.sharing), so revoking takes effect
 *    immediately and there are no stored copies to clean up; leaving a wing removes the member from the view;
 *  - only allow-listed fields; weight, mood, notes and macros never appear; a meal photo appears ONLY as a 5-minute signed URL
 *    and only while its owner has BOTH shareMeals and sharePhotos on (the path is re-validated at read time);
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

    // Members are read in parallel (latency ~ one member, not N). Reads per member: 1 prefs, then only if they consent:
    // <= MEALS_PER_MEMBER meals, their check-ins of the last 7 days and today's steps.
    await Promise.all(memberIds.slice(0, MAX_MEMBERS).map(async (m) => {
      const prefs = (await db.doc(`users/${m}/clubPrefs/main`).get()).data()?.sharing ?? {};
      const key = memberKey(id, m);
      const author = m === uid || prefs.shareName === true ? names.get(m) || null : null;
      const jobs: Promise<unknown>[] = [];
      if (prefs.shareMeals === true || m === uid) {
        jobs.push(personal(m, COLL.meals).orderBy("occurredAt", "desc").limit(MEALS_PER_MEMBER).get().then((snap) => {
          return Promise.all(snap.docs.map(async (d) => {
            const item: Record<string, unknown> = { memberKey: key, mine: m === uid, author, occurredAt: d.get("occurredAt"), ...projectMeal(d.data()) };
            const mp = d.get("mediaPath");
            if (typeof mp === "string" && mp.startsWith(`meals/${m}/`) && (m === uid || prefs.sharePhotos === true)) {
              try { const s = await signPath(mp, PHOTO_URL_TTL_SECONDS); item.photoUrl = s.url; item.photoExpiresAt = s.expiresAt; } catch { /* no photo rather than a failed feed */ }
            }
            meals.push(item);
          }));
        }));
      }
      if (prefs.shareProgress === true || m === uid) {
        jobs.push(Promise.all([personal(m, COLL.checkins).where("localDate", ">=", week).get(), personal(m, COLL.activity).where("localDate", "==", today).get()]).then(([ci, act]) => {
          const by: Record<string, number> = {};
          act.docs.forEach((d) => { by[d.get("source")] = d.get("steps"); });
          progress.push({ memberKey: key, mine: m === uid, author, checkinDaysLast7: ci.size, stepsToday: effectiveSteps(by)?.steps ?? null });
        }));
      }
      await Promise.all(jobs);
    }));
    meals.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
    return json(req, 200, { meals: meals.slice(0, 50), progress, requestId }, requestId);
  });
}

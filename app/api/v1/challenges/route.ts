import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid } from "@/lib/server/v1/content";
import { memberChallengeView, participationRef } from "@/lib/server/v1/challenges";
import { jerusalemDate } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * GET /api/v1/challenges - published challenges, plus closed/archived ones the caller joined.
 * Each item carries the caller's OWN progress only. No other member's data, no counts, no ranking.
 */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const now = Date.now(), today = jerusalemDate(now);
    const adminFlag = await isAdminUid(uid);
    const snap = await admin.firestore().collection("clubChallenges").where("status", "in", ["פורסם", "סגור", "ארכיון"]).limit(300).get();
    const mine = await Promise.all(snap.docs.map((d) => participationRef(uid, d.id).get()));
    const rows = snap.docs.map((d, i) => ({ id: d.id, c: d.data() as any, p: mine[i].exists ? mine[i].data() : null }))
      .filter(({ c, p }) => c.status === "פורסם" || !!p);
    const items = await Promise.all(rows.map(({ id, c, p }) => memberChallengeView(uid, adminFlag, id, c, p, today, now)));
    const rank = (x: any) => (x.joined && x.open ? 0 : x.open ? 1 : 2);
    items.sort((a, b) => rank(a) - rank(b) || a.startDate.localeCompare(b.startDate));
    return json(req, 200, { items, today, requestId }, requestId);
  });
}

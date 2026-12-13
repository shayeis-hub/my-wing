import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { isAdminUid } from "@/lib/server/v1/content";
import { attendeesOf, memberView, startsAtMs } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
const KEEP_PAST_MS = 60 * 86400000;

/**
 * GET /api/v1/sessions - the activity board: published sessions (upcoming first, then recent past),
 * plus cancelled sessions the caller was registered for. Drafts are never returned.
 * Every item carries `entitled` and `registered`; join link and recording only when allowed.
 */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const now = Date.now();
    const adminFlag = await isAdminUid(uid);
    const snap = await admin.firestore().collection("clubSessions").where("status", "in", ["פורסם", "בוטל"]).limit(500).get();
    const rows = snap.docs.map((d) => ({ id: d.id, s: d.data() as any }))
      .filter(({ s }) => (s.status === "פורסם" || attendeesOf(s).includes(uid)) && startsAtMs(s) >= now - KEEP_PAST_MS);
    const items = await Promise.all(rows.map(({ id, s }) => memberView(uid, adminFlag, id, s, now)));
    const upcoming = items.filter((x) => x.phase !== "ended").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const past = items.filter((x) => x.phase === "ended").sort((a, b) => b.startsAt.localeCompare(a.startsAt));
    return json(req, 200, { items: [...upcoming, ...past], now: new Date(now).toISOString(), requestId }, requestId);
  });
}

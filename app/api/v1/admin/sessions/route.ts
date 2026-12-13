import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { nowIso, withAdmin } from "@/lib/server/v1/content";
import { attendeesOf, parseSession, phaseOf, startsAtMs } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/sessions - every session (drafts, published, cancelled), newest start first. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection("clubSessions").limit(500).get();
    const now = Date.now();
    const items = snap.docs.map((d) => {
      const s = d.data() as any;
      return { id: d.id, title: s.title, activity: s.activity, date: s.date, time: s.time, durationMin: s.durationMin, hostName: s.hostName, access: s.access, status: s.status, phase: phaseOf(s, now), capacity: s.capacity ?? null, registeredCount: attendeesOf(s).length, hasRecording: !!s.recordingContentId, revision: s.revision, updatedAt: s.updatedAt ?? null };
    }).sort((a, b) => startsAtMs(b) - startsAtMs(a));
    return json(req, 200, { items, requestId }, requestId);
  });
}

/** POST /api/v1/admin/sessions - create a draft session. */
export async function POST(req: Request) {
  return withAdmin(req, async (uid, requestId) => {
    if (!(await allowRate(`v1sessions:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseSession(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const ref = admin.firestore().collection("clubSessions").doc();
    const now = nowIso();
    const doc = { ...p.v, status: "טיוטה", revision: 1, attendeeIds: [], recordingContentId: null, reminderOffsetsMin: [1440, 60], createdAt: now, updatedAt: now, createdBy: uid, publishedAt: null };
    await ref.set(doc);
    const { attendeeIds, ...out } = doc;
    return json(req, 201, { id: ref.id, ...out, registeredCount: 0, requestId }, requestId);
  });
}

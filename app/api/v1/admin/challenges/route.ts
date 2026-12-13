import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { nowIso, withAdmin } from "@/lib/server/v1/content";
import { adminChallengeView, parseChallenge } from "@/lib/server/v1/challenges";
import { jerusalemDate } from "@/lib/server/v1/sessions";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/challenges - every challenge (any status). Aggregate joinedCount only, never who joined. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection("clubChallenges").limit(500).get();
    const today = jerusalemDate(Date.now());
    const items = snap.docs.map((d) => adminChallengeView(d.id, d.data(), today)).sort((a: any, b: any) => String(b.startDate).localeCompare(String(a.startDate)));
    return json(req, 200, { items, requestId }, requestId);
  });
}

/** POST /api/v1/admin/challenges - create a draft challenge. */
export async function POST(req: Request) {
  return withAdmin(req, async (uid, requestId) => {
    if (!(await allowRate(`v1challenges:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseChallenge(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const ref = admin.firestore().collection("clubChallenges").doc();
    const now = nowIso();
    const doc = { ...p.v, status: "טיוטה", revision: 1, joinedCount: 0, createdAt: now, updatedAt: now, createdBy: uid, publishedAt: null };
    await ref.set(doc);
    return json(req, 201, { ...adminChallengeView(ref.id, doc), requestId }, requestId);
  });
}

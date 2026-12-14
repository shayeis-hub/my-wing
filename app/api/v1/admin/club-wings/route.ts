import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { audit, nowIso, withAdmin } from "@/lib/server/v1/content";
import { adminWingView, parseWing } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** GET /api/v1/admin/club-wings - every wing, any status. Counts only, never who is in a wing. */
export async function GET(req: Request) {
  return withAdmin(req, async (_uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().collection("clubWings").limit(500).get();
    const now = nowIso();
    const items = snap.docs.map((d) => adminWingView(d.id, d.data(), now)).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
    return json(req, 200, { items, requestId }, requestId);
  });
}

/** POST /api/v1/admin/club-wings - create a draft wing. */
export async function POST(req: Request) {
  return withAdmin(req, async (uid, requestId) => {
    if (!(await allowRate(`v1clubwings:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseWing(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    getAdminApp();
    const db = admin.firestore();
    const ref = db.collection("clubWings").doc();
    const now = nowIso();
    const doc = { ...p.v, status: "טיוטה", revision: 1, seats: {}, createdAt: now, updatedAt: now, createdBy: uid, publishedAt: null };
    await ref.set(doc);
    await audit(db, uid, "club_wing_create", { id: ref.id }, requestId);
    return json(req, 201, { ...adminWingView(ref.id, doc, now), requestId }, requestId);
  });
}

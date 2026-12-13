import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { canAccess, isAdminUid, nowIso } from "@/lib/server/v1/content";
import { emptyDoc, ownView, parseStepValues, profileRef, STEPS, statusRef, suggestionsFor, doneCount, type ProfileDoc, type StepId } from "@/lib/server/v1/onboarding";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

const entitledNow = async (uid: string, adminFlag: boolean) => canAccess(uid, adminFlag, { id: "club", access: "חברים" });

/**
 * GET /api/v1/me/onboarding - the caller's OWN journey: steps, progress, own profile values, and practical suggestions.
 * `entitled:false` means the journey is not open yet (no active membership): nothing else is returned.
 */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    if (!(await entitledNow(uid, adminFlag))) return json(req, 200, { entitled: false, status: "locked", requestId }, requestId);
    const snap = await profileRef(uid).get();
    const doc = (snap.exists ? snap.data() : emptyDoc()) as ProfileDoc;
    const view = ownView(doc);
    return json(req, 200, { entitled: true, ...view, suggestions: await suggestionsFor(uid, adminFlag, doc.values.goal), requestId }, requestId);
  });
}

/**
 * PUT /api/v1/me/onboarding
 *   { step: "basics"|..., values?: {...} }  saves that step (only its own fields) and marks it done; saving can be repeated to update.
 *   { complete: true }                      finishes the journey even if steps are missing (never blocks club use).
 * Requires an active membership. One transaction updates the private profile and the status-only mirror for admins.
 */
export async function PUT(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`v1onb:${uid}`, 60, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const isStep = typeof b?.step === "string", isComplete = b?.complete === true;
    if (isStep === isComplete) return fail(req, 400, "bad_request", "Send either step or complete", requestId);
    let idx = -1, vals: any = {};
    if (isStep) {
      idx = STEPS.findIndex((s) => s.id === b.step);
      if (idx < 0) return fail(req, 400, "bad_request", "Invalid field: step", requestId);
      const p = parseStepValues(b.step as StepId, b.values);
      if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
      vals = p.v;
    }
    getAdminApp();
    const adminFlag = await isAdminUid(uid);
    if (!(await entitledNow(uid, adminFlag))) return fail(req, 403, "not_entitled", "Membership required", requestId);
    const db = admin.firestore();
    const pref = profileRef(uid), sref = statusRef(uid);
    const user = await db.doc(`users/${uid}`).get();
    const displayName = (user.data() as any)?.displayName ?? null;
    const now = nowIso();
    const next = await db.runTransaction(async (tx) => {
      const s = await tx.get(pref);
      const cur = (s.exists ? s.data() : emptyDoc()) as ProfileDoc;
      const d: ProfileDoc = { ...cur, values: { ...cur.values, ...vals }, parts: [...cur.parts], startedAt: cur.startedAt ?? now, revision: (cur.revision ?? 0) + 1, updatedAt: now };
      if (isStep) d.parts[idx] = true;
      if ((isComplete || d.parts.every(Boolean)) && !d.completedAt) d.completedAt = now;
      tx.set(pref, d);
      tx.set(sref, { displayName, parts: d.parts, doneCount: doneCount(d.parts), startedAt: d.startedAt, completedAt: d.completedAt, updatedAt: now });
      return d;
    });
    return json(req, 200, { entitled: true, ...ownView(next), suggestions: await suggestionsFor(uid, adminFlag, next.values.goal), requestId }, requestId);
  });
}

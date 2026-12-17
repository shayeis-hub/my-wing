import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { DEFAULT_PREFERENCES, POLICY_VERSION, parsePatch, type Preferences } from "@/lib/server/v1/preferences";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

// users/{uid}/clubPrefs/main  - server-only (no client rule matches it); purged by account deletion
// users/{uid}/consents/{id}  - append-only consent log, one entry per changed sharing or ai key

export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const snap = await admin.firestore().doc(`users/${uid}/clubPrefs/main`).get();
    const d = snap.exists ? (snap.data() as Preferences) : DEFAULT_PREFERENCES;
    return json(req, 200, { sharing: d.sharing, notifications: d.notifications, ai: { ...DEFAULT_PREFERENCES.ai, ...d.ai }, revision: d.revision ?? 0, requestId }, requestId);
  });
}

/** PATCH and PUT are the same operation (partial update guarded by `revision`); PUT exists because the portal's restricted proxy forwards only GET/POST/PUT. Nothing changes without an explicit request. */
async function update(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`v1prefs:${uid}`, 30, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown;
    try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const parsed = parsePatch(body);
    if (!parsed.ok) return fail(req, 400, "bad_request", `Invalid field: ${parsed.reason}`, requestId);
    const { patch } = parsed;

    getAdminApp();
    const db = admin.firestore();
    const ref = db.doc(`users/${uid}/clubPrefs/main`);
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? (snap.data() as Preferences) : DEFAULT_PREFERENCES;
      if ((cur.revision ?? 0) !== patch.revision) return { conflict: cur.revision ?? 0 } as const;
      const next: Preferences = {
        sharing: { ...cur.sharing, ...patch.sharing },
        notifications: { ...cur.notifications, ...patch.notifications },
        ai: { ...DEFAULT_PREFERENCES.ai, ...cur.ai, ...patch.ai },
        revision: (cur.revision ?? 0) + 1,
      };
      tx.set(ref, { ...next, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      for (const [k, v] of Object.entries(patch.sharing ?? {})) {
        if (cur.sharing[k as keyof Preferences["sharing"]] === v) continue; // log real changes only
        tx.set(db.collection(`users/${uid}/consents`).doc(), {
          key: `sharing.${k}`, value: v, policyVersion: POLICY_VERSION, requestId,
          at: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      for (const [k, v] of Object.entries(patch.ai ?? {})) {
        if ((cur.ai?.[k as keyof Preferences["ai"]] ?? false) === v) continue;
        tx.set(db.collection(`users/${uid}/consents`).doc(), {
          key: `ai.${k}`, value: v, policyVersion: POLICY_VERSION, requestId,
          at: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      return { next } as const;
    });
    if ("conflict" in result) return fail(req, 409, "revision_conflict", `Current revision is ${result.conflict}`, requestId);
    return json(req, 200, { ...result.next, requestId }, requestId);
  });
}
export const PATCH = update;
export const PUT = update;

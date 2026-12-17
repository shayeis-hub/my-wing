import { admin, getAdminApp } from "@/lib/firebase/admin";
import { DEFAULT_PREFERENCES, POLICY_VERSION, type Preferences } from "@/lib/server/v1/preferences";

export type ConsentSource = "app" | "club";

const prefsRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/clubPrefs/main`); };

export async function readAiConsent(uid: string): Promise<boolean> {
  return (await prefsRef(uid).get()).data()?.ai?.aiProcessing === true;
}

/** Sets `ai.aiProcessing` in the app's preferences (where the data lives), bumps the revision and logs one consent entry. Returns whether it changed. */
export async function writeAiConsent(uid: string, value: boolean, source: ConsentSource): Promise<boolean> {
  const db = admin.firestore();
  const ref = prefsRef(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? (snap.data() as Preferences) : DEFAULT_PREFERENCES;
    if ((cur.ai?.aiProcessing ?? false) === value) return false;
    tx.set(ref, {
      ...cur,
      sharing: cur.sharing ?? DEFAULT_PREFERENCES.sharing,
      notifications: cur.notifications ?? DEFAULT_PREFERENCES.notifications,
      ai: { ...DEFAULT_PREFERENCES.ai, ...cur.ai, aiProcessing: value },
      revision: (cur.revision ?? 0) + 1,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    tx.set(db.collection(`users/${uid}/consents`).doc(), { key: "ai.aiProcessing", value, policyVersion: POLICY_VERSION, source, at: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  });
}

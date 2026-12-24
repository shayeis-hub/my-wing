import { randomUUID } from "crypto";
import { admin, getAdminApp } from "@/lib/firebase/admin";

/** The member's explicit consent to have conversation text processed by the external AI provider. Separate from the tracking-data consent. */
export const CHAT_CONSENT_VERSION = "2026-12-22";
const ref = (uid: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/coachingConsent/chat`); };

/** Fails closed: unreadable or older-version consent counts as none. */
export async function hasChatConsent(uid: string): Promise<boolean> {
  try {
    const d = (await ref(uid).get()).data() as { granted?: boolean; version?: string } | undefined;
    return d?.granted === true && d.version === CHAT_CONSENT_VERSION;
  } catch {
    return false;
  }
}

export async function setChatConsent(uid: string, granted: boolean): Promise<void> {
  const at = new Date().toISOString();
  await ref(uid).set({ granted, version: CHAT_CONSENT_VERSION, at });
  await admin.firestore().doc(`users/${uid}/consents/${randomUUID()}`).set({ key: "coaching.aiChat", value: granted, policyVersion: CHAT_CONSENT_VERSION, source: "club", at });
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { isCoachActive } from "@/lib/subscription";
import { coachAccessAuthorizes, coachLinkLegacy } from "@/lib/server/coachLink";

export class MenuAuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function storageBucket() {
  getAdminApp();
  return admin.storage().bucket(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
}

/** True if clientId is a member (other than the coach) of a wing the coach owns AND the client's coachAccess names this coach. */
export async function coachHasClient(coachId: string, clientId: string): Promise<boolean> {
  if (!clientId || clientId === coachId) return false;
  getAdminApp();
  const snap = await admin
    .firestore()
    .collection("wings")
    .where("ownerId", "==", coachId)
    .where("memberIds", "array-contains", clientId)
    .limit(1)
    .get();
  if (snap.empty) return false;
  // Wing membership alone is not proof of a coaching relationship: the client's
  // OWN record (written only by the server when they joined via the coach's
  // invite) must name this coach. COACH_LINK_LEGACY=1 is an emergency switch
  // back to the old wing-membership-only check.
  const ca = (await admin.firestore().doc(`users/${clientId}`).get()).data()?.coachAccess;
  return coachAccessAuthorizes(ca, coachId, coachLinkLegacy());
}

/** Throws MenuAuthError unless the caller is an active dietitian who owns this client. */
export async function assertCoachOwnsClient(coachId: string, clientId: string): Promise<{ coachName: string }> {
  getAdminApp();
  const coachData = (await admin.firestore().doc(`users/${coachId}`).get()).data() ?? {};
  if (!(coachData.accountType === "business" && isCoachActive(coachData.coach))) {
    throw new MenuAuthError(403, "Coach plan inactive");
  }
  if (!(await coachHasClient(coachId, clientId))) throw new MenuAuthError(403, "Not your client");
  return { coachName: coachData.displayName ?? "" };
}

/** Deletes a client's menu docs (draft + published) and the uploaded files. */
export async function deleteClientMenu(coachId: string, clientId: string): Promise<void> {
  getAdminApp();
  const db = admin.firestore();
  await Promise.all([db.doc(`clientMenus/${clientId}`).delete(), db.doc(`clientMenuDrafts/${clientId}`).delete()]);
  await storageBucket()
    .deleteFiles({ prefix: `menus/${coachId}/${clientId}/` })
    .catch(() => { /* files may not exist */ });
}

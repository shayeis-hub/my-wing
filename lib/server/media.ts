import { admin, getAdminApp } from "@/lib/firebase/admin";
import { storageBucket } from "@/lib/server/coachMenu";
import { docMediaPath } from "@/lib/server/imageUrl";

/** Signed URLs live this long. Short on purpose: after access is revoked (left the wing, coach removed) an already-issued URL dies within minutes. */
export const MEDIA_URL_TTL_SECONDS = 300;

export type MediaKind = "meal" | "post";
export type MediaRef = { kind: MediaKind; wingId: string; id: string };

const COLL: Record<MediaKind, string> = { meal: "meals", post: "posts" };

type Ctx = { wings: Map<string, string[] | null>; users: Map<string, FirebaseFirestore.DocumentData | null> };
export const newCtx = (): Ctx => ({ wings: new Map(), users: new Map() });

async function wingMembers(c: Ctx, wingId: string): Promise<string[] | null> {
  if (!c.wings.has(wingId)) {
    const s = await admin.firestore().doc(`wings/${wingId}`).get();
    c.wings.set(wingId, s.exists ? ((s.data()?.memberIds as string[]) ?? []) : null);
  }
  return c.wings.get(wingId)!;
}
async function userDoc(c: Ctx, uid: string) {
  if (!c.users.has(uid)) {
    const s = await admin.firestore().doc(`users/${uid}`).get();
    c.users.set(uid, s.exists ? s.data()! : null);
  }
  return c.users.get(uid)!;
}

/**
 * Decides whether `requester` may see the image of ONE item (not "any file in
 * the bucket"). Allowed when:
 *  - requester is the owner; or
 *  - the item is not marked private AND requester is currently a member of the
 *    wing the item belongs to; or
 *  - requester is the owner's active dietitian (coachAccess) - meals only; private items only with coachAccess.consentPrivate.
 * Membership is read live, so leaving a wing revokes access immediately for new URLs.
 */
export async function authorizeMedia(
  requester: string,
  ref: MediaRef,
  c: Ctx = newCtx()
): Promise<{ ok: true; path: string } | { ok: false }> {
  getAdminApp();
  if (!ref || !(ref.kind in COLL) || typeof ref.wingId !== "string" || typeof ref.id !== "string") return { ok: false };
  if (!/^[\w-]{1,128}$/.test(ref.wingId) || !/^[\w-]{1,160}$/.test(ref.id)) return { ok: false };
  const snap = await admin.firestore().doc(`wings/${ref.wingId}/${COLL[ref.kind]}/${ref.id}`).get();
  if (!snap.exists) return { ok: false };
  const d = snap.data()!;
  const owner = typeof d.userId === "string" ? d.userId : "";
  const path = docMediaPath(d, process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
  if (!owner || !path || !path.startsWith(`${COLL[ref.kind]}/${owner}/`)) return { ok: false };
  if (requester === owner) return { ok: true, path };

  const isPrivate = d.visibility === "private";
  if (!isPrivate) {
    const members = await wingMembers(c, ref.wingId);
    if (members && members.includes(requester) && members.includes(owner)) {
      // A member's meal photo reaches other members only with that member's consent (privacy by default).
      if (ref.kind !== "meal") return { ok: true, path };
      const s = (await admin.firestore().doc(`users/${owner}/clubPrefs/main`).get()).data()?.sharing;
      if (s?.shareMeals === true && s?.sharePhotos === true) return { ok: true, path };
    }
  }
  if (ref.kind === "meal") {
    const ca = (await userDoc(c, owner))?.coachAccess;
    // Professional access is the client's explicit act (joining via the dietitian's invite -> coachAccess).
    // Items the client marked private additionally need an explicit coachAccess.consentPrivate === true.
    if (ca?.active && ca.coachId === requester && (!isPrivate || ca.consentPrivate === true)) return { ok: true, path };
  }
  return { ok: false };
}

export async function signPath(path: string, ttlSeconds = MEDIA_URL_TTL_SECONDS): Promise<{ url: string; expiresAt: number }> {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  const [url] = await storageBucket().file(path).getSignedUrl({ version: "v4", action: "read", expires: expiresAt });
  return { url, expiresAt };
}

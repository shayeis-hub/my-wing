import { admin, getAdminApp } from "@/lib/firebase/admin";
import { decodeCursor, encodeCursor } from "@/lib/server/v1/tracking";

export const COLL = { meals: "trackMeals", checkins: "trackCheckins", weights: "trackWeights", activity: "trackActivity" } as const;
export const personal = (uid: string, name: string) => { getAdminApp(); return admin.firestore().collection(`users/${uid}/${name}`); };

export const pageLimit = (url: URL, def = 20) => Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "", 10) || def, 1), 50);

/** Newest-first page of the caller's own collection; the cursor is opaque. */
export async function listOwn(uid: string, name: string, orderField: string, url: URL) {
  const limit = pageLimit(url);
  let q: FirebaseFirestore.Query = personal(uid, name).orderBy(orderField, "desc").orderBy(admin.firestore.FieldPath.documentId(), "desc");
  const cur = decodeCursor(url.searchParams.get("cursor"));
  if (url.searchParams.get("cursor") && !cur) return { bad: true as const };
  if (cur) q = q.startAfter(cur[0], cur[1]);
  const snap = await q.limit(limit + 1).get();
  const docs = snap.docs.slice(0, limit);
  const last = docs[docs.length - 1];
  return {
    bad: false as const,
    items: docs.map((d) => ({ id: d.id, ...d.data() })),
    nextCursor: snap.docs.length > limit && last ? encodeCursor(String(last.get(orderField)), last.id) : null,
  };
}

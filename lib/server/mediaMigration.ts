import type { Firestore } from "firebase-admin/firestore";
import type { Bucket } from "@google-cloud/storage";
import { docMediaPath } from "@/lib/server/imageUrl";

export type BackfillResult = { scanned: number; needed: number; updated: number; unparseable: string[] };

/** Fills `imagePath` on meals/posts that only have a legacy `imageURL`. Dry-run unless apply=true. Never touches other fields. */
export async function backfillImagePaths(db: Firestore, bucketName: string, apply: boolean): Promise<BackfillResult> {
  const r: BackfillResult = { scanned: 0, needed: 0, updated: 0, unparseable: [] };
  for (const coll of ["meals", "posts"]) {
    const snap = await db.collectionGroup(coll).get();
    for (const d of snap.docs) {
      const data = d.data();
      if (!data.imageURL && !data.imagePath) continue;
      r.scanned++;
      if (data.imagePath) continue;
      r.needed++;
      const p = docMediaPath(data, bucketName);
      if (!p || !p.startsWith(`${coll}/${data.userId}/`)) { r.unparseable.push(d.ref.path); continue; }
      if (apply) { await d.ref.update({ imagePath: p }); r.updated++; }
    }
  }
  return r;
}

export type RotateResult = { files: number; withToken: number; rotated: number };

/**
 * Removes the permanent download token from meals/ and posts/ objects so old
 * getDownloadURL links stop working. Refuses to run unless every meal/post
 * doc that has an image already has `imagePath` (i.e. backfill is complete),
 * so no legitimate image becomes unreachable. Dry-run unless apply=true.
 */
export async function rotateDownloadTokens(db: Firestore, bucket: Bucket, apply: boolean): Promise<RotateResult> {
  for (const coll of ["meals", "posts"]) {
    const snap = await db.collectionGroup(coll).get();
    const missing = snap.docs.filter((d) => d.data().imageURL && !d.data().imagePath);
    if (missing.length) throw new Error(`Backfill incomplete: ${missing.length} ${coll} docs lack imagePath (e.g. ${missing[0].ref.path})`);
  }
  const r: RotateResult = { files: 0, withToken: 0, rotated: 0 };
  for (const prefix of ["meals/", "posts/"]) {
    const [files] = await bucket.getFiles({ prefix });
    for (const f of files) {
      r.files++;
      const tok = (f.metadata?.metadata as Record<string, string> | undefined)?.firebaseStorageDownloadTokens;
      if (!tok) continue;
      r.withToken++;
      if (apply) { await f.setMetadata({ metadata: { firebaseStorageDownloadTokens: null } }); r.rotated++; }
    }
  }
  return r;
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { signPath } from "@/lib/server/media";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { checkPhoto, PHOTO_MAX_BYTES } from "@/lib/server/v1/photo";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

const bucket = () => admin.storage().bucket(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
const EXTS = ["jpg", "png", "webp"];

/** POST raw image bytes (Content-Type image/jpeg|png|webp, max 1 MB). Stored at avatars/{uid}/club.<ext>; a URL is never accepted or fetched. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`v1photo:${uid}`, 10, 3600))) return fail(req, 429, "rate_limited", "Too many uploads", requestId);
    const declaredLen = Number(req.headers.get("content-length") ?? "0");
    if (declaredLen > PHOTO_MAX_BYTES) return fail(req, 413, "too_large", "Image too large", requestId);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const c = checkPhoto(req.headers.get("content-type"), bytes);
    if (!c.ok) return fail(req, c.status, c.reason, "Invalid image", requestId);

    getAdminApp();
    const path = `avatars/${uid}/club.${c.ext}`;
    const b = bucket();
    await b.file(path).save(Buffer.from(bytes), { contentType: c.contentType, resumable: false, metadata: { cacheControl: "private, max-age=0" } });
    await Promise.all(EXTS.filter((e) => e !== c.ext).map((e) => b.file(`avatars/${uid}/club.${e}`).delete({ ignoreNotFound: true }).catch(() => undefined)));
    await admin.firestore().doc(`users/${uid}`).set({ clubPhoto: { path, updatedAt: new Date().toISOString() } }, { merge: true });
    const { url, expiresAt } = await signPath(path);
    return json(req, 200, { url, expiresAt, requestId }, requestId);
  });
}

export async function DELETE(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const b = bucket();
    await Promise.all(EXTS.map((e) => b.file(`avatars/${uid}/club.${e}`).delete({ ignoreNotFound: true })));
    await admin.firestore().doc(`users/${uid}`).set({ clubPhoto: admin.firestore.FieldValue.delete() }, { merge: true });
    return json(req, 200, { ok: true, requestId }, requestId);
  });
}

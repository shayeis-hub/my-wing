import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight } from "@/lib/server/v1/http";
import { coverUrlFor, itemRef, nowIso, publishedRef, validId, withAdmin } from "@/lib/server/v1/content";
import { checkPhoto, COVER_MAX_BYTES } from "@/lib/server/v1/photo";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ id: string }> };

const bucket = () => admin.storage().bucket(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
const EXTS = ["jpg", "png", "webp"];
const pathOf = (id: string, ext: string) => `covers/${id}/cover.${ext}`;

/** Keeps the published snapshot pointing at the current cover, so a new cover does not need a republish. */
async function syncPublished(id: string, cover: unknown) {
  const pref = publishedRef(id);
  if ((await pref.get()).exists) await pref.update({ cover });
}

/** POST raw image bytes (image/jpeg|png|webp, max 2 MB) as the cover of a BOOK item. Admin only; a URL is never accepted or fetched. */
export async function POST(req: Request, ctx: Ctx) {
  return withAdmin(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1cover:${uid}`, 30, 3600))) return fail(req, 429, "rate_limited", "Too many uploads", requestId);
    if (Number(req.headers.get("content-length") ?? "0") > COVER_MAX_BYTES) return fail(req, 413, "too_large", "Image too large", requestId);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const c = checkPhoto(req.headers.get("content-type"), bytes, COVER_MAX_BYTES);
    if (!c.ok) return fail(req, c.status, c.reason, "Invalid image", requestId);
    getAdminApp();
    const ref = itemRef(id);
    const s = await ref.get();
    if (!s.exists) return fail(req, 404, "not_found", "Not found", requestId);
    if ((s.data() as any).kind !== "ספר") return fail(req, 400, "bad_request", "Covers are for books only", requestId);
    const b = bucket();
    const path = pathOf(id, c.ext);
    await b.file(path).save(Buffer.from(bytes), { contentType: c.contentType, resumable: false, metadata: { cacheControl: "private, max-age=0" } });
    await Promise.all(EXTS.filter((e) => e !== c.ext).map((e) => b.file(pathOf(id, e)).delete({ ignoreNotFound: true }).catch(() => undefined)));
    const cover = { path, updatedAt: nowIso() };
    await ref.update({ cover });
    await syncPublished(id, cover);
    return json(req, 200, { coverUrl: await coverUrlFor(cover), hasCover: true, requestId }, requestId);
  });
}

export async function DELETE(req: Request, ctx: Ctx) {
  return withAdmin(req, async (_uid, requestId) => {
    const { id } = await ctx.params;
    if (!validId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    getAdminApp();
    const ref = itemRef(id);
    if (!(await ref.get()).exists) return fail(req, 404, "not_found", "Not found", requestId);
    const b = bucket();
    await Promise.all(EXTS.map((e) => b.file(pathOf(id, e)).delete({ ignoreNotFound: true })));
    await ref.update({ cover: admin.firestore.FieldValue.delete() });
    const pref = publishedRef(id);
    if ((await pref.get()).exists) await pref.update({ cover: admin.firestore.FieldValue.delete() });
    return json(req, 200, { coverUrl: "", hasCover: false, requestId }, requestId);
  });
}

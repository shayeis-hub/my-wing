import { admin } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, personal } from "@/lib/server/v1/store";
import { parseMealPatch } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);
type Ctx = { params: Promise<{ id: string }> };
const okId = (id: string) => /^[\w-]{1,64}$/.test(id);

// The path is built from the VERIFIED uid, so another user's document can never be addressed.
export async function PATCH(req: Request, { params }: Ctx) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await params;
    if (!okId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseMealPatch(body, uid);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    const { revision, ...fields } = p.data;
    const ref = personal(uid, COLL.meals).doc(id);
    const res = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { code: 404 } as const;
      if ((s.data()!.revision ?? 0) !== revision) return { code: 409, cur: s.data()!.revision ?? 0 } as const;
      const next = { ...s.data(), ...fields, revision: revision + 1, updatedAt: new Date().toISOString() };
      tx.set(ref, next);
      return { code: 200, next } as const;
    });
    if (res.code === 404) return fail(req, 404, "not_found", "Not found", requestId);
    if (res.code === 409) return fail(req, 409, "revision_conflict", `Current revision is ${res.cur}`, requestId);
    return json(req, 200, { id, ...res.next, requestId }, requestId);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await params;
    if (!okId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    await personal(uid, COLL.meals).doc(id).delete();
    return json(req, 200, { ok: true, requestId }, requestId);
  });
}

import { admin } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { COLL, listOwn, personal } from "@/lib/server/v1/store";
import { parseCheckin } from "@/lib/server/v1/tracking";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const r = await listOwn(uid, COLL.checkins, "localDate", new URL(req.url));
    if (r.bad) return fail(req, 400, "bad_request", "Invalid cursor", requestId);
    return json(req, 200, { items: r.items, nextCursor: r.nextCursor, requestId }, requestId);
  });
}

/** One check-in per local day (doc id = date). Creating needs no revision; updating needs the current one. Weight is rejected: it lives only in /me/weights. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const p = parseCheckin(body);
    if (!p.ok) return fail(req, 400, "bad_request", `Invalid field: ${p.reason}`, requestId);
    const { revision, localDate, ...fields } = p.data;
    const ref = personal(uid, COLL.checkins).doc(localDate);
    const res = await admin.firestore().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      const cur = s.exists ? (s.data()!.revision ?? 0) : 0;
      if (s.exists && revision !== cur) return { code: 409, cur } as const;
      if (!s.exists && revision !== undefined && revision !== 0) return { code: 409, cur: 0 } as const;
      const now = new Date().toISOString();
      const next = { ...(s.exists ? s.data() : { createdAt: now }), ...fields, localDate, revision: cur + 1, updatedAt: now };
      tx.set(ref, next);
      return { code: s.exists ? 200 : 201, next } as const;
    });
    if (res.code === 409) return fail(req, 409, "revision_conflict", `Current revision is ${res.cur}`, requestId);
    return json(req, res.code, { id: localDate, ...res.next, requestId }, requestId);
  });
}

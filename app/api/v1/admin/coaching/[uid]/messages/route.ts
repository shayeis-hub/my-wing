import { fail, json, preflight } from "@/lib/server/v1/http";
import { validId, withAdmin } from "@/lib/server/v1/content";
import { admin } from "@/lib/firebase/admin";
import { adminThread, parseText, staffMessage, validClientId } from "@/lib/server/v1/coaching";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST /api/v1/admin/coaching/{uid}/messages { text, clientId? } - staff reply. Allowed only while THIS admin holds the conversation. */
export async function POST(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  return withAdmin(req, async (adminUid, requestId) => {
    const { uid } = await ctx.params;
    if (!validId(uid)) return fail(req, 400, "invalid_id", "Invalid id", requestId);
    let body: any; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const text = parseText(body?.text);
    if (!text) return fail(req, 400, "invalid_text", "Message must be 1-1000 characters", requestId);
    if (body?.clientId !== undefined && !validClientId(body.clientId)) return fail(req, 400, "invalid_client_id", "Invalid clientId", requestId);
    const name = (await admin.auth().getUser(adminUid).catch(() => null))?.displayName ?? null;
    const r = await staffMessage(uid, { uid: adminUid, name }, text, body?.clientId ?? null);
    if (!r.ok) return fail(req, 409, r.code, "Take over the conversation before replying", requestId);
    const v = await adminThread(uid);
    return json(req, r.replay ? 200 : 201, { ...v, thread: { ...v.thread, assignedToMe: true }, requestId }, requestId);
  });
}

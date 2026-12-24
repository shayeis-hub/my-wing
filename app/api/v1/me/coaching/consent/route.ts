import { getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { setChatConsent } from "@/lib/server/safety/consent";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/** POST /api/v1/me/coaching/consent { granted: boolean } - the member's own consent for external AI processing of the conversation. */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const body = (await req.json().catch(() => null)) as { granted?: unknown } | null;
    if (typeof body?.granted !== "boolean") return fail(req, 400, "bad_request", "granted must be a boolean", requestId);
    await setChatConsent(uid, body.granted);
    return json(req, 200, { aiConsent: body.granted, requestId }, requestId);
  });
}

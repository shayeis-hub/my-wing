import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { wingpactAiConsent } from "@/lib/server/clubLinkClient";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { seatRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * Club portal view of the member's AI-processing consent. The consent itself lives with the app data, so this route only relays to
 * the app backend, using the app account the member connected to their club seat (never a value from the client).
 */
async function linkedAppUid(uid: string): Promise<string | null> {
  getAdminApp();
  const seat = (await seatRef(uid).get()).data();
  return seat?.status === "מחובר" && typeof seat.appUid === "string" ? seat.appUid : null;
}

export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const appUid = await linkedAppUid(uid);
    if (!appUid) return json(req, 200, { available: false, aiProcessing: false, requestId }, requestId);
    const r = await wingpactAiConsent(appUid);
    if (!r?.ok || typeof r.json?.aiProcessing !== "boolean") return fail(req, 503, "unavailable", "Try again later", requestId);
    return json(req, 200, { available: true, aiProcessing: r.json.aiProcessing, requestId }, requestId);
  });
}

export async function PUT(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`v1aiconsent:${uid}`, 30, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let body: unknown; try { body = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
    const value = (body as { aiProcessing?: unknown } | null)?.aiProcessing;
    if (keys.length !== 1 || typeof value !== "boolean") return fail(req, 400, "bad_request", "Invalid field: aiProcessing", requestId);
    const appUid = await linkedAppUid(uid);
    if (!appUid) return fail(req, 409, "not_linked", "Connect your Wingpact account first", requestId);
    const r = await wingpactAiConsent(appUid, value);
    if (!r?.ok || typeof r.json?.aiProcessing !== "boolean") return fail(req, 503, "unavailable", "Try again later", requestId);
    return json(req, 200, { available: true, aiProcessing: r.json.aiProcessing, requestId }, requestId);
  });
}

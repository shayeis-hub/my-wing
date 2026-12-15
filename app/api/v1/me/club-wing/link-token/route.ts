import { randomBytes } from "crypto";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { audit, nowIso } from "@/lib/server/v1/content";
import { entitled, normEmail, proofRef, PROOF_TTL_MIN } from "@/lib/server/v1/clubLink";
import { appUrl, seatRef, validWingId, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * POST /api/v1/me/club-wing/link-token - a one-time proof that the caller owns the e-mail of their club seat.
 * The portal sends the member to the app with it ("continue to the app"); the app backend sends it back to resolve/confirm so an
 * app account with an UNVERIFIED e-mail can still connect to the wing the club already knows belongs to that e-mail.
 * Needs a live seat and an open (published) wing with an app wing; the token is bound to that seat, e-mail and wing.
 * Only the SHA-256 of the token is stored. The token is returned once, inside `url` when CLUB_WING_APP_URL is configured.
 */
export async function POST(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    if (!(await allowRate(`clubtoken:${uid}`, 10, 3600))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    const now = nowIso();
    const ss = await seatRef(uid).get();
    const seat = ss.exists ? (ss.data() as any) : null;
    const live = !!seat && (seat.status === "מחובר" || (!!seat.expiresAt && seat.expiresAt > now));
    const email = seat ? normEmail(seat.emailLower) : null;
    if (!seat || !live || !email || !validWingId(String(seat.wingId))) return fail(req, 404, "no_seat", "No active seat", requestId);
    if (!(await entitled(uid))) return fail(req, 403, "not_entitled", "Active club membership required", requestId);
    const ws = await wingRef(seat.wingId).get();
    const w = ws.exists ? (ws.data() as any) : null;
    if (!w || !w.appWingId || w.status === "ארכיון") return fail(req, 404, "no_seat", "No active seat", requestId);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + PROOF_TTL_MIN * 60_000).toISOString();
    await proofRef(token).set({ uid, emailLower: email, wingId: seat.wingId, createdAt: now, expiresAt, usedAt: null, appUid: null });
    getAdminApp(); await audit(admin.firestore(), uid, "club_link_token_issued", { wingId: seat.wingId }, requestId).catch(() => {});
    const base = appUrl();
    let url: string | null = null;
    if (base) { try { const u = new URL(base); u.searchParams.set("club", token); url = u.toString(); } catch { url = null; } }
    return json(req, 200, { token, url, expiresAt, requestId }, requestId);
  });
}

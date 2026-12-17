/**
 * Server-to-server client for the Derech Keva <-> Wingpact link (PR 3b). Never imported by client code.
 * The same shared secret (CLUB_LINK_SECRET) authenticates both directions:
 *   Wingpact -> club API  (CLUB_API_URL):     resolve / confirm  (and disconnect in a later step)
 *   club API -> Wingpact  (WINGPACT_API_URL): create-wing
 * Short timeout, no secrets or full e-mails in logs.
 */
const TIMEOUT_MS = 5000;
export const linkSecret = () => { const s = process.env.CLUB_LINK_SECRET; return s && s.length >= 24 ? s : null; };
export const linkEnabled = () => process.env.CLUB_LINK_ENABLED === "1";

/** https only; plain http is accepted solely for a local address outside production (local end-to-end tests). */
export const allowedBase = (base: string): boolean => /^https:\/\//.test(base) || (process.env.VERCEL_ENV !== "production" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(base));

async function post(baseEnv: "CLUB_API_URL" | "WINGPACT_API_URL", path: string, body: unknown, timeoutMs = TIMEOUT_MS): Promise<{ ok: boolean; status: number; json: any } | null> {
  const base = process.env[baseEnv], secret = linkSecret();
  if (!base || !secret || !allowedBase(base)) return null;
  try {
    const r = await fetch(base.replace(/\/+$/, "") + path, {
      method: "POST", headers: { "Content-Type": "application/json", "x-club-link-secret": secret }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), cache: "no-store",
    });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  } catch {
    return null;
  }
}
/** `proof` = the one-time e-mail-ownership token from the club portal (used when the account e-mail is not verified); with it `appUid` lets a half-finished link be retried. */
export const clubResolve = (email: string, proof?: { proof: string; appUid: string }) => post("CLUB_API_URL", "/api/v1/internal/club-link/resolve", proof ? { email, proof: proof.proof, appUid: proof.appUid } : { email });
export const clubConfirm = (email: string, appUid: string, proof?: string) => post("CLUB_API_URL", "/api/v1/internal/club-link/confirm", proof ? { email, appUid, proof } : { email, appUid });
export const wingpactCreateWing = (clubWingId: string, name: string) => post("WINGPACT_API_URL", "/api/internal/club/create-wing", { clubWingId, name });
export const clubDisconnect = (appUid: string) => post("CLUB_API_URL", "/api/v1/internal/club-link/disconnect", { appUid });
export const wingpactRemoveMember = (appUid: string, appWingId: string) => post("WINGPACT_API_URL", "/api/internal/club/remove-member", { appUid, appWingId });
export const wingpactConfigured = () => !!(process.env.WINGPACT_API_URL && linkSecret());
/** Embed pilot: the club API asks Wingpact for a one-time sign-in token for a connected member (server-to-server). */
export const clubEmbedEnabled = () => process.env.CLUB_EMBED_ENABLED === "1"; // the club API deployment has no CLUB_LINK_ENABLED, so this flag stands alone (the shared secret is still required)
export const wingpactEmbedToken = (appUid: string) => post("WINGPACT_API_URL", "/api/internal/club/embed-token", { appUid });
/** Reads (no `value`) or sets the member's aiProcessing consent, which is stored with the app data. */
export const wingpactAiConsent = (appUid: string, value?: boolean) => post("WINGPACT_API_URL", "/api/internal/club/ai-consent", value === undefined ? { appUid } : { appUid, value });
/** The member's short activity summary for the coaching assistant. Short timeout and no retry: the assistant answers without it when this is slow. */
export const COACH_CONTEXT_TIMEOUT_MS = 2500;
export const wingpactCoachContext = (appUid: string) => post("WINGPACT_API_URL", "/api/internal/club/coach-context", { appUid }, COACH_CONTEXT_TIMEOUT_MS);

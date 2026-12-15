/**
 * Derech Keva e-mail ownership proof, client side. The club portal sends the member to `.../login?club=<token>`;
 * the token must survive sign-up / sign-in (several page loads, possibly a Google redirect) until the link call has used it.
 * It lives only in sessionStorage (this tab, gone when it closes), is removed from the address bar at once, and is dropped
 * as soon as the server has used or refused it.
 */
export const PROOF_KEY = "clubProof";
const PROOF = /^[A-Za-z0-9_-]{43}$/;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const proofFromSearch = (search: string): string | null => {
  const v = new URLSearchParams(search).get("club");
  return v && PROOF.test(v) ? v : null;
};
export const storeProof = (s: Store, token: string) => { try { s.setItem(PROOF_KEY, token); } catch { /* storage unavailable */ } };
export const readProof = (s: Store): string | null => { try { const v = s.getItem(PROOF_KEY); return v && PROOF.test(v) ? v : null; } catch { return null; } };
export const clearProof = (s: Store) => { try { s.removeItem(PROOF_KEY); } catch { /* ignore */ } };
/** Removes `club` from a query string and returns the remaining one ("" or "?a=b"). */
export const withoutProof = (search: string): string => { const p = new URLSearchParams(search); p.delete("club"); const q = p.toString(); return q ? `?${q}` : ""; };

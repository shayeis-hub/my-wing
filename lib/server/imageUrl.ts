/**
 * Storage object paths. Legacy docs stored a tokenized getDownloadURL in
 * `imageURL`; new docs store only `imagePath`. Either way we resolve to an
 * OBJECT PATH and never fetch an arbitrary URL (no SSRF surface).
 */
export function pathFromLegacyUrl(raw: unknown, bucket: string | undefined): string | null {
  if (typeof raw !== "string" || raw.length > 2000 || !bucket) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "firebasestorage.googleapis.com" || u.port) return null;
  if (u.username || u.password) return null;
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^/]+)$/);
  if (!m || m[1] !== bucket) return null;
  try { return decodeURIComponent(m[2]); } catch { return null; }
}

const SAFE_PATH = /^(meals|posts)\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_.-]{1,128}$/;

/** True for a clean `meals|posts/{uid}/{file}` path (no traversal, no extra segments). */
export function isMediaPath(p: unknown): p is string {
  return typeof p === "string" && SAFE_PATH.test(p) && !p.includes("..");
}

/** The object path in a meal/post doc (imagePath first, legacy imageURL as fallback). */
export function docMediaPath(d: { imagePath?: unknown; imageURL?: unknown }, bucket: string | undefined): string | null {
  const p = typeof d.imagePath === "string" ? d.imagePath : pathFromLegacyUrl(d.imageURL, bucket);
  return isMediaPath(p) ? p : null;
}

/** Accepts imagePath or a legacy URL from a client, only if it is one of `uid`'s own meal images. */
export function ownMealPath(input: { imagePath?: unknown; imageUrl?: unknown }, bucket: string | undefined, uid: string): string | null {
  const p = typeof input.imagePath === "string" ? input.imagePath : pathFromLegacyUrl(input.imageUrl, bucket);
  return isMediaPath(p) && p.startsWith(`meals/${uid}/`) ? p : null;
}

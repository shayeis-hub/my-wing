/**
 * Only fetch images that live in OUR Firebase Storage bucket (SSRF guard).
 * Returns the normalised URL if allowed, else null.
 */
export function allowedStorageImageUrl(raw: unknown, bucket: string | undefined, uid: string): string | null {
  if (typeof raw !== "string" || raw.length > 2000 || !bucket) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "firebasestorage.googleapis.com" || u.port) return null;
  if (u.username || u.password) return null;
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^/]+)$/);
  if (!m || m[1] !== bucket) return null;
  let objectPath: string;
  try { objectPath = decodeURIComponent(m[2]); } catch { return null; }
  if (!objectPath.startsWith(`meals/${uid}/`) || objectPath.includes("..")) return null;
  return u.toString();
}

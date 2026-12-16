/** Profile-photo contract: raw bytes only (never a URL, so there is no server-side fetch and no SSRF surface). */
export const PHOTO_MAX_BYTES = 1024 * 1024;
export const COVER_MAX_BYTES = 4 * 1024 * 1024;
export const PHOTO_MIN_BYTES = 100;
const TYPES: Record<string, { ext: string; magic: (b: Uint8Array) => boolean }> = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  "image/webp": { ext: "webp", magic: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
};

export type PhotoCheck = { ok: true; contentType: string; ext: string } | { ok: false; status: 400 | 413 | 415; reason: string };

/** The declared Content-Type must be allow-listed AND match the file's real signature. */
export function checkPhoto(declaredType: string | null, bytes: Uint8Array, maxBytes = PHOTO_MAX_BYTES): PhotoCheck {
  const type = (declaredType ?? "").split(";")[0].trim().toLowerCase();
  const t = TYPES[type];
  if (!t) return { ok: false, status: 415, reason: "unsupported_type" };
  if (bytes.length > maxBytes) return { ok: false, status: 413, reason: "too_large" };
  if (bytes.length < PHOTO_MIN_BYTES) return { ok: false, status: 400, reason: "too_small" };
  if (!t.magic(bytes)) return { ok: false, status: 415, reason: "signature_mismatch" };
  return { ok: true, contentType: type, ext: t.ext };
}

import { timingSafeEqual } from "crypto";

/** Constant-time string compare. Never true when either side is empty/undefined. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** True iff the request carries `Authorization: Bearer <expected>` and `expected` is configured. */
export function hasBearer(req: Request, expected: string | undefined): boolean {
  return safeEqual(req.headers.get("authorization"), expected ? `Bearer ${expected}` : undefined);
}

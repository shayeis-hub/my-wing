import { randomUUID } from "crypto";
import { getUidFromRequest } from "@/lib/server/auth";

/**
 * Shared plumbing for /api/v1 (the API consumed by the Derech Keva portal).
 * - uid comes ONLY from a verified Firebase ID token.
 * - CORS: exact-match allowlist from V1_ALLOWED_ORIGINS (comma separated).
 *   No wildcard, no reflection of unknown origins, credentials never allowed
 *   (the API uses bearer tokens, not cookies).
 * - Errors are always { code, message, requestId } and never include stack traces.
 */

export function allowedOrigins(): string[] {
  return (process.env.V1_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const h: Record<string, string> = { Vary: "Origin" };
  if (origin && allowedOrigins().includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, PATCH, POST, PUT, DELETE, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Authorization, Content-Type, Idempotency-Key";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}

export function preflight(req: Request): Response {
  const origin = req.headers.get("origin");
  const ok = !origin || allowedOrigins().includes(origin);
  return new Response(null, { status: ok ? 204 : 403, headers: corsHeaders(req) });
}

export function json(req: Request, status: number, body: unknown, requestId?: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(requestId ? { "X-Request-Id": requestId } : {}), ...corsHeaders(req) },
  });
}

export function fail(req: Request, status: number, code: string, message: string, requestId: string): Response {
  return json(req, status, { code, message, requestId }, requestId);
}

/** Runs `fn` for an authenticated caller; converts unexpected errors into a generic 503 without details. */
export async function withAuth(req: Request, fn: (uid: string, requestId: string) => Promise<Response>): Promise<Response> {
  const requestId = randomUUID();
  const uid = await getUidFromRequest(req);
  if (!uid) return fail(req, 401, "unauthenticated", "Sign in required", requestId);
  try {
    return await fn(uid, requestId);
  } catch (err) {
    console.error("v1 error", requestId, err instanceof Error ? err.message : "unknown");
    return fail(req, 503, "temporarily_unavailable", "Try again later", requestId);
  }
}

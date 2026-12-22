import { randomUUID } from "crypto";
import { getUidFromRequest } from "@/lib/server/auth";
import { withRequestCache } from "@/lib/server/v1/requestCache";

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

const seqParam = (v: unknown): number | undefined => (/^\d{1,9}$/.test(String(v ?? "")) ? Number(v) : undefined);
export function msgCursor(after: unknown, before?: unknown): { after?: number; before?: number } {
  const a = seqParam(after), b = seqParam(before);
  return a !== undefined ? { after: a } : b !== undefined ? { before: b } : {};
}
export const queryOf = (req: Request, key: string): string | null => new URL(req.url).searchParams.get(key);
export function sinceParam(req: Request): string | undefined {
  const v = queryOf(req, "since");
  return v && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(v) ? v : undefined;
}

/** Runs `fn` for an authenticated caller; converts unexpected errors into a generic 503 without details. */
export async function withAuth(req: Request, fn: (uid: string, requestId: string) => Promise<Response>): Promise<Response> {
  const requestId = randomUUID();
  const uid = await getUidFromRequest(req);
  if (!uid) return fail(req, 401, "unauthenticated", "Sign in required", requestId);
  try {
    return await withRequestCache(() => fn(uid, requestId));
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    console.error("v1 error", requestId, message);
    // A spent database quota does not clear by retrying: say so, and clients stop polling.
    if (message.includes("RESOURCE_EXHAUSTED")) return fail(req, 503, "quota_exceeded", "Service is over its usage limit", requestId);
    return fail(req, 503, "temporarily_unavailable", "Try again later", requestId);
  }
}

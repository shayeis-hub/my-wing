/** Why a reply fell back to the fixed text. Codes only: never member ids, message text or model output. */
export function logReplyFailure(e: unknown, stage: string, ms: number): string {
  const err = e as { name?: unknown; message?: unknown; status?: unknown; constructor?: { name?: string } };
  const message = typeof err?.message === "string" ? err.message : "";
  const reason = /^ai_[a-z_]+$/.test(message) ? message : err?.constructor?.name ?? "unknown";
  console.error("coach reply failed", JSON.stringify({ reason, stage, ms, ...(typeof err?.status === "number" ? { status: err.status } : {}) }));
  return `${reason} · ${stage} · ${ms}ms${typeof err?.status === "number" ? ` · ${err.status}` : ""}`;
}

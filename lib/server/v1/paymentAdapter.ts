import { ingestPaidPeriod, type IngestResult, type PaidPeriodEvent } from "@/lib/server/v1/paymentEvents";

/**
 * What a future provider integration must implement: turn its own raw event into the neutral PaidPeriodEvent (or null if it
 * is not a "paid until" fact). Verification of the provider's authenticity, and resolving the uid from the provider's
 * customer, belong to that adapter and are NOT built here.
 */
export interface PaymentAdapter {
  readonly id: string;
  normalize(raw: unknown): PaidPeriodEvent | null;
}

export async function deliver(adapter: PaymentAdapter, raw: unknown, nowMs = Date.now()): Promise<IngestResult> {
  const ev = adapter.normalize(raw);
  if (!ev || ev.adapter !== adapter.id) return { outcome: "rejected", reason: "invalid_event" };
  return ingestPaidPeriod(ev, nowMs);
}

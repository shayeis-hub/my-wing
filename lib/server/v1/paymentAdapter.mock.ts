import { testGrantsAllowed } from "@/lib/server/v1/content";
import type { PaymentAdapter } from "@/lib/server/v1/paymentAdapter";

/** Test-only adapter. Cannot be created in Production (no emulator, VERCEL_ENV=production, or a non-staging project). Never imported from app/. */
export function createMockAdapter(): PaymentAdapter {
  if (!testGrantsAllowed()) throw new Error("The mock payment adapter is not available here");
  return {
    id: "mock",
    normalize(raw: unknown) {
      const r = raw as Record<string, unknown> | null;
      if (!r || typeof r !== "object") return null;
      return { adapter: "mock", eventId: r.eventId, uid: r.uid, membershipId: r.membershipId, periodEnd: r.periodEnd, occurredAt: r.occurredAt, sequence: r.sequence ?? null, plan: r.plan ?? null } as never;
    },
  };
}

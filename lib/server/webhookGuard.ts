import type { Firestore, DocumentReference } from "firebase-admin/firestore";

export type ClaimResult = "process" | "duplicate" | "in-flight" | "stale";
const LEASE_MS = 60_000;

/**
 * Idempotency + ordering for provider webhooks.
 *  - duplicate: this exact event id was already fully processed -> skip (answer 200).
 *  - in-flight: another delivery is processing it right now -> skip (answer 200).
 *  - stale: the provider timestamp is older than the newest event already applied for
 *    this user (an old EXPIRATION arriving after a newer RENEWAL) -> skip, never overwrite.
 *  - process: apply it, then call completeEvent(); on failure call releaseEvent() so the
 *    provider's retry is processed instead of being mistaken for a duplicate.
 * Ledger: billingEvents/{provider}_{eventId}. Order marker: users/{uid}.subscriptionMeta.lastEventMs.
 */
export async function claimEvent(
  db: Firestore, provider: string, eventId: string | undefined, userRef: DocumentReference, tsMs: number | undefined, type: string
): Promise<{ result: ClaimResult; ledger?: DocumentReference }> {
  if (!eventId) return { result: "process" }; // provider sent no id: cannot dedupe, still apply (ordering below still protects)
  const ledger = db.doc(`billingEvents/${provider}_${eventId.replace(/[^\w-]/g, "_").slice(0, 200)}`);
  const result = await db.runTransaction<ClaimResult>(async (tx) => {
    const [led, user] = await Promise.all([tx.get(ledger), tx.get(userRef)]);
    const now = Date.now();
    const l = led.data();
    if (l?.status === "done") return "duplicate";
    if (l?.status === "processing" && now - (l.claimedAtMs ?? 0) < LEASE_MS) return "in-flight";
    const last = (user.data()?.subscriptionMeta?.lastEventMs as number | undefined) ?? 0;
    if (tsMs && last && tsMs < last) {
      tx.set(ledger, { provider, type, uid: userRef.id, tsMs, status: "done", stale: true, claimedAtMs: now });
      return "stale";
    }
    tx.set(ledger, { provider, type, uid: userRef.id, tsMs: tsMs ?? null, status: "processing", claimedAtMs: now });
    return "process";
  });
  return { result, ledger };
}

export async function completeEvent(ledger: DocumentReference | undefined, userRef: DocumentReference, tsMs: number | undefined) {
  if (ledger) await ledger.set({ status: "done", doneAtMs: Date.now() }, { merge: true });
  if (tsMs) await userRef.set({ subscriptionMeta: { lastEventMs: tsMs } }, { merge: true });
}

export async function releaseEvent(ledger: DocumentReference | undefined) {
  if (ledger) await ledger.delete().catch(() => {});
}

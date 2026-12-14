import { admin, getAdminApp } from "@/lib/firebase/admin";
import { testGrantsAllowed } from "@/lib/server/v1/content";
import { docRef, eventRef, membershipAccess, transition, validPlan, type MembershipDoc, type Plan } from "@/lib/server/v1/membership";

/**
 * Internal, provider-neutral entry for ONE normalized fact: "this membership is paid until X".
 * There is no HTTP route, webhook, signature check, customer record or provider SDK here, and nothing in app/ calls this.
 * A future provider adapter normalizes its own events into PaidPeriodEvent and calls ingestPaidPeriod server-side.
 *
 * Guarantees (one transaction: ledger entry + membership document + membership event, reads before writes):
 *  - a repeated event id is a no-op (duplicate), so a period is never extended twice;
 *  - an older event (by sequence when both sides have one, otherwise by event time) is ignored;
 *  - a period that does not end later than the current access end never shortens or rewinds anything;
 *  - an event that happened before a newer revoke does not bring the membership back;
 *  - a frozen membership is NOT changed (what a payment means during a freeze is a product decision still open).
 * Not handled on purpose: refunds, failed or repeated charges, provider changes.
 *
 * Collections: users/{uid}/membershipInbound/{adapter}__{eventId} = incoming ids (this file);
 * users/{uid}/membershipEvents = the membership history (membership.ts). They are deliberately separate.
 */
export type PaidPeriodEvent = {
  adapter: string;            // which adapter produced it; namespaces event ids
  eventId: string;            // unique per adapter
  uid: string;
  membershipId: string;       // the provider-neutral id of this membership/subscription; bound to the uid on the first event
  periodEnd: string;          // ISO: paid until
  occurredAt: string;         // ISO: when it happened at the source
  sequence?: number | null;   // optional monotonic counter per membership, when the source has one
  plan?: Plan | null;
};
export type IngestResult = { outcome: "applied" | "ignored" | "rejected" | "duplicate"; reason: string };

/** Data sanity guard against garbage (not a product rule): no paid period ends more than this far ahead. */
export const MAX_PERIOD_DAYS = 800;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const ADAPTER = /^[a-z][a-z0-9_-]{0,31}$/;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);

export function validateEvent(e: PaidPeriodEvent, nowMs: number): string | null {
  if (!e || typeof e !== "object") return "invalid_event";
  if (typeof e.adapter !== "string" || !ADAPTER.test(e.adapter)) return "invalid_adapter";
  if (typeof e.eventId !== "string" || !ID.test(e.eventId)) return "invalid_event_id";
  if (typeof e.membershipId !== "string" || !ID.test(e.membershipId)) return "invalid_membership_id";
  if (typeof e.uid !== "string" || !UID.test(e.uid)) return "invalid_uid";
  const occ = ms(e.occurredAt), end = ms(e.periodEnd);
  if (!Number.isFinite(occ) || occ > nowMs + FUTURE_SKEW_MS) return "invalid_occurred_at";
  if (!Number.isFinite(end)) return "invalid_period_end";
  if (end <= nowMs) return "period_already_over";
  if (end > nowMs + MAX_PERIOD_DAYS * 86400000) return "period_too_far";
  if (e.sequence != null && !(Number.isInteger(e.sequence) && e.sequence >= 0)) return "invalid_sequence";
  if (!validPlan(e.plan)) return "invalid_plan";
  return null;
}

export async function ingestPaidPeriod(e: PaidPeriodEvent, nowMs = Date.now()): Promise<IngestResult> {
  const bad = validateEvent(e, nowMs);
  if (bad) return { outcome: "rejected", reason: bad };
  if (e.adapter === "mock" && !testGrantsAllowed()) return { outcome: "rejected", reason: "adapter_unavailable" };
  getAdminApp();
  const db = admin.firestore();
  const ledger = db.doc(`users/${e.uid}/membershipInbound/${e.adapter}__${e.eventId}`);
  // Global claim: one membershipId (per adapter namespace) belongs to exactly one account, decided inside the same transaction.
  const binding = db.doc(`membershipBindings/${e.adapter}__${e.membershipId}`);
  return db.runTransaction(async (tx): Promise<IngestResult> => {
    const userS = await tx.get(db.doc(`users/${e.uid}`));
    const ledS = await tx.get(ledger);
    const memS = await tx.get(docRef(db, e.uid));
    const bindS = await tx.get(binding);
    if (!userS.exists) return { outcome: "rejected", reason: "unknown_user" };
    if (ledS.exists) { const l = ledS.data() as { outcome?: string; reason?: string }; return { outcome: "duplicate", reason: `${l.outcome}:${l.reason}` }; }
    const cur = memS.exists ? (memS.data() as MembershipDoc & { payment?: { membershipId?: string; lastEventAt?: string; lastSequence?: number | null } }) : undefined;
    const pay = cur?.payment;
    const bind = () => { if (!bindS.exists) tx.set(binding, { uid: e.uid, adapter: e.adapter, membershipId: e.membershipId, boundAt: new Date(nowMs).toISOString() }); };
    const record = (outcome: "applied" | "ignored", reason: string, rev: number | null) => {
      bind();
      tx.set(ledger, { adapter: e.adapter, eventId: e.eventId, membershipId: e.membershipId, occurredAt: e.occurredAt, periodEnd: e.periodEnd, sequence: e.sequence ?? null, outcome, reason, membershipRev: rev, receivedAt: new Date(nowMs).toISOString() });
      return { outcome, reason } as IngestResult;
    };
    if (bindS.exists && (bindS.data() as { uid?: string }).uid !== e.uid) return { outcome: "rejected", reason: "membership_bound_elsewhere" };
    if (pay?.membershipId && pay.membershipId !== e.membershipId) return { outcome: "rejected", reason: "membership_mismatch" };
    if (cur?.status === "frozen") return { outcome: "rejected", reason: "frozen_unsupported" };
    const occ = ms(e.occurredAt);
    if (pay) {
      const stale = e.sequence != null && pay.lastSequence != null ? e.sequence <= pay.lastSequence : occ < ms(pay.lastEventAt);
      if (stale) return record("ignored", "stale_event", null);
    }
    if (cur?.status === "revoked" && ms(cur.updatedAt) > occ) return record("ignored", "superseded_by_revoke", null);
    const access = membershipAccess(cur, nowMs);
    if (access.active) {
      if (cur?.status === "active" && !cur.until) return record("ignored", "already_indefinite", null);
      if (ms(e.periodEnd) <= ms(access.accessUntil)) return record("ignored", "not_an_extension", null);
    }
    const r = transition(cur, { type: "grant", source: "payment", plan: e.plan ?? cur?.plan ?? null, until: e.periodEnd }, nowMs, `payment:${e.adapter}`);
    if (!r.ok) return { outcome: "rejected", reason: r.code };
    const next = { ...r.next, payment: { membershipId: e.membershipId, lastEventId: e.eventId, lastEventAt: e.occurredAt, lastSequence: e.sequence ?? null } };
        tx.set(docRef(db, e.uid), next as Record<string, unknown>);
    tx.set(eventRef(db, e.uid, r.event.rev), r.event as unknown as Record<string, unknown>);
    return record("applied", "period_extended", r.event.rev);
  });
}

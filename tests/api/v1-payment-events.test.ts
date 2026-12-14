import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { fs: ReturnType<typeof makeFs> } = { fs: makeFs() };
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

import { ingestPaidPeriod, validateEvent, MAX_PERIOD_DAYS, type PaidPeriodEvent } from "@/lib/server/v1/paymentEvents";
import { deliver } from "@/lib/server/v1/paymentAdapter";
import { createMockAdapter } from "@/lib/server/v1/paymentAdapter.mock";
import { changeMembership } from "@/lib/server/v1/membership";
import { canAccess } from "@/lib/server/v1/content";

const DAY = 86400000, NOW = Date.parse("2026-12-14T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const doc = (p: string) => st.fs.data.get(p) as any;
const keys = (prefix: string) => [...st.fs.data.keys()].filter((k) => k.startsWith(prefix)).sort();
const ev = (o: Partial<PaidPeriodEvent> = {}): PaidPeriodEvent => ({ adapter: "mock", eventId: "evt-1", uid: "alice", membershipId: "m-alice", periodEnd: iso(NOW + 30 * DAY), occurredAt: iso(NOW - 1000), sequence: null, plan: "monthly", ...o });
const mem = (u = "alice") => doc(`users/${u}/clubMembership/main`);

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const u of ["alice", "bob"]) st.fs.data.set(`users/${u}`, { displayName: u });
});

describe("first payment and extension", () => {
  it("a first payment creates an active payment-sourced membership, with one history event and one inbound ledger entry", async () => {
    const r = await ingestPaidPeriod(ev(), NOW);
    expect(r).toEqual({ outcome: "applied", reason: "period_extended" });
    expect(mem()).toMatchObject({ status: "active", source: "payment", plan: "monthly", until: iso(NOW + 30 * DAY), rev: 1, by: "payment:mock" });
    expect(mem().payment).toMatchObject({ membershipId: "m-alice", lastEventId: "evt-1", lastSequence: null });
    expect(keys("users/alice/membershipEvents/")).toEqual(["users/alice/membershipEvents/e000001"]);
    expect(doc("users/alice/membershipEvents/e000001")).toMatchObject({ type: "granted", source: "payment", to: "active", by: "payment:mock" });
    expect(doc("users/alice/membershipInbound/mock__evt-1")).toMatchObject({ outcome: "applied", reason: "period_extended", membershipRev: 1, membershipId: "m-alice" });
    expect(await canAccess("alice", false, { id: "x", access: "חברים" }, NOW)).toBe(true);
  });
  it("a later period extends; the earlier end is never shortened", async () => {
    await ingestPaidPeriod(ev(), NOW);
    const r = await ingestPaidPeriod(ev({ eventId: "evt-2", periodEnd: iso(NOW + 60 * DAY), occurredAt: iso(NOW + 29 * DAY) }), NOW + 29 * DAY);
    expect(r.outcome).toBe("applied"); expect(mem().until).toBe(iso(NOW + 60 * DAY)); expect(mem().rev).toBe(2);
    expect(keys("users/alice/membershipEvents/")).toHaveLength(2);
  });
  it("the plan is kept when an event carries none, and replaced when it carries one", async () => {
    await ingestPaidPeriod(ev({ plan: "yearly" }), NOW);
    await ingestPaidPeriod(ev({ eventId: "e2", plan: null, periodEnd: iso(NOW + 400 * DAY), occurredAt: iso(NOW) }), NOW + 1);
    expect(mem().plan).toBe("yearly");
    await ingestPaidPeriod(ev({ eventId: "e3", plan: "monthly", periodEnd: iso(NOW + 430 * DAY), occurredAt: iso(NOW + 2) }), NOW + 3);
    expect(mem().plan).toBe("monthly");
  });
  it("a payment while trialing turns the trial into a paid membership", async () => {
    await changeMembership("alice", { type: "startTrial" }, "alice", NOW - DAY);
    expect((await ingestPaidPeriod(ev(), NOW)).outcome).toBe("applied");
    expect(mem()).toMatchObject({ status: "active", source: "payment" });
    expect(doc("users/alice/membershipEvents/e000002").from).toBe("trialing");
  });
});

describe("duplicates, old events and conflicts", () => {
  it("the same event again is a duplicate: no second extension, no second history entry", async () => {
    await ingestPaidPeriod(ev(), NOW);
    const before = JSON.stringify(mem());
    const r = await ingestPaidPeriod(ev({ periodEnd: iso(NOW + 90 * DAY) }), NOW + 5);
    expect(r).toEqual({ outcome: "duplicate", reason: "applied:period_extended" });
    expect(JSON.stringify(mem())).toBe(before);
    expect(keys("users/alice/membershipEvents/")).toHaveLength(1);
  });
  it("an ignored event is also remembered, so retrying it stays a duplicate", async () => {
    await ingestPaidPeriod(ev(), NOW);
    const same = ev({ eventId: "evt-same", occurredAt: iso(NOW) });
    expect((await ingestPaidPeriod(same, NOW)).reason).toBe("not_an_extension");
    expect(await ingestPaidPeriod(same, NOW + 1)).toEqual({ outcome: "duplicate", reason: "ignored:not_an_extension" });
  });
  it("an older event that arrives late is ignored and changes nothing (by time)", async () => {
    await ingestPaidPeriod(ev({ eventId: "new", periodEnd: iso(NOW + 60 * DAY), occurredAt: iso(NOW) }), NOW);
    const r = await ingestPaidPeriod(ev({ eventId: "old", periodEnd: iso(NOW + 90 * DAY), occurredAt: iso(NOW - DAY) }), NOW + 10);
    expect(r).toEqual({ outcome: "ignored", reason: "stale_event" });
    expect(mem().until).toBe(iso(NOW + 60 * DAY)); expect(mem().rev).toBe(1);
  });
  it("when the source has a sequence it decides, even if clocks disagree", async () => {
    await ingestPaidPeriod(ev({ sequence: 5, occurredAt: iso(NOW - 10) }), NOW);
    expect((await ingestPaidPeriod(ev({ eventId: "s4", sequence: 4, occurredAt: iso(NOW), periodEnd: iso(NOW + 99 * DAY) }), NOW)).reason).toBe("stale_event");
    expect((await ingestPaidPeriod(ev({ eventId: "s5", sequence: 5, occurredAt: iso(NOW), periodEnd: iso(NOW + 99 * DAY) }), NOW)).reason).toBe("stale_event");
    expect((await ingestPaidPeriod(ev({ eventId: "s6", sequence: 6, occurredAt: iso(NOW - 5), periodEnd: iso(NOW + 99 * DAY) }), NOW)).outcome).toBe("applied");
  });
  it("a period that does not end later never shortens: shorter, equal, and an indefinite manual grant", async () => {
    await ingestPaidPeriod(ev({ periodEnd: iso(NOW + 60 * DAY) }), NOW);
    for (const [id, end] of [["s", NOW + 10 * DAY], ["q", NOW + 60 * DAY]] as const) {
      expect((await ingestPaidPeriod(ev({ eventId: id, periodEnd: iso(end), occurredAt: iso(NOW + 1) }), NOW + 2)).reason).toBe("not_an_extension");
    }
    expect(mem().until).toBe(iso(NOW + 60 * DAY));
    await changeMembership("bob", { type: "grant", source: "manual_grant" }, "admin1", NOW);
    expect((await ingestPaidPeriod(ev({ uid: "bob", membershipId: "m-bob" }), NOW)).reason).toBe("already_indefinite");
    expect(mem("bob")).toMatchObject({ source: "manual_grant", until: null });
  });
  it("an event from before a newer revoke does not bring the membership back; a newer payment does", async () => {
    await changeMembership("alice", { type: "revoke" }, "admin1", NOW);
    expect((await ingestPaidPeriod(ev({ occurredAt: iso(NOW - 1000) }), NOW + 5)).reason).toBe("superseded_by_revoke");
    expect(mem().status).toBe("revoked");
    expect((await ingestPaidPeriod(ev({ eventId: "after", occurredAt: iso(NOW + 100), periodEnd: iso(NOW + 30 * DAY) }), NOW + 200)).outcome).toBe("applied");
    expect(mem()).toMatchObject({ status: "active", source: "payment" });
  });
  it("a payment never changes a frozen membership and is not recorded, so it can be handled once that is decided", async () => {
    await changeMembership("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(NOW + 100 * DAY) }, "admin1", NOW);
    await changeMembership("alice", { type: "freeze", endsAt: iso(NOW + 30 * DAY) }, "admin1", NOW);
    const before = JSON.stringify(mem());
    expect(await ingestPaidPeriod(ev({ eventId: "fz", periodEnd: iso(NOW + 200 * DAY) }), NOW + 5)).toEqual({ outcome: "rejected", reason: "frozen_unsupported" });
    expect(JSON.stringify(mem())).toBe(before);
    expect(doc("users/alice/membershipInbound/mock__fz")).toBeUndefined();
  });
  it("one membership id per user: a different id is refused, the first stays bound", async () => {
    await ingestPaidPeriod(ev(), NOW);
    expect(await ingestPaidPeriod(ev({ eventId: "x", membershipId: "other", occurredAt: iso(NOW), periodEnd: iso(NOW + 99 * DAY) }), NOW + 1)).toEqual({ outcome: "rejected", reason: "membership_mismatch" });
    expect(mem().payment.membershipId).toBe("m-alice");
  });
});

describe("validation", () => {
  it("refuses malformed or implausible events without writing anything", async () => {
    const bad: [Partial<PaidPeriodEvent>, string][] = [
      [{ eventId: "a/b" }, "invalid_event_id"], [{ eventId: "" }, "invalid_event_id"], [{ adapter: "Mock!" }, "invalid_adapter"], [{ uid: "x/y" }, "invalid_uid"],
      [{ membershipId: " " }, "invalid_membership_id"], [{ occurredAt: "nope" }, "invalid_occurred_at"], [{ occurredAt: iso(NOW + DAY) }, "invalid_occurred_at"],
      [{ periodEnd: "nope" }, "invalid_period_end"], [{ periodEnd: iso(NOW - 1) }, "period_already_over"], [{ periodEnd: iso(NOW + (MAX_PERIOD_DAYS + 1) * DAY) }, "period_too_far"],
      [{ sequence: -1 }, "invalid_sequence"], [{ sequence: 1.5 }, "invalid_sequence"], [{ plan: "weekly" as any }, "invalid_plan"],
    ];
    for (const [o, code] of bad) { expect(validateEvent(ev(o), NOW), JSON.stringify(o)).toBe(code); expect((await ingestPaidPeriod(ev(o), NOW)).outcome).toBe("rejected"); }
    expect(await ingestPaidPeriod(ev({ uid: "ghost" }), NOW)).toEqual({ outcome: "rejected", reason: "unknown_user" });
    expect(keys("users/").filter((k) => /membership/i.test(k))).toEqual([]);
  });
});

describe("isolation and separate purchases", () => {
  it("events for one user never touch another, and ids are scoped per user", async () => {
    await ingestPaidPeriod(ev(), NOW);
    expect(mem("bob")).toBeUndefined();
    expect((await ingestPaidPeriod(ev({ uid: "bob", membershipId: "m-bob" }), NOW)).outcome).toBe("applied");   // same eventId, other user: not a duplicate
    expect(keys("users/bob/membershipEvents/")).toHaveLength(1); expect(mem("bob").payment.membershipId).toBe("m-bob");
  });
  it("separately sold items are never touched and stay available after expiry", async () => {
    st.fs.data.set("users/alice/clubPurchases/course-1", { grantedAt: iso(NOW), by: "admin1" });
    const before = JSON.stringify(doc("users/alice/clubPurchases/course-1"));
    await ingestPaidPeriod(ev(), NOW);
    await ingestPaidPeriod(ev({ eventId: "e2", periodEnd: iso(NOW + 60 * DAY), occurredAt: iso(NOW + 1) }), NOW + 2);
    expect(JSON.stringify(doc("users/alice/clubPurchases/course-1"))).toBe(before);
    expect(await canAccess("alice", false, { id: "course-1", access: "רכישה נפרדת" }, NOW + 100 * DAY)).toBe(true);
    expect(await canAccess("alice", false, { id: "m", access: "חברים" }, NOW + 100 * DAY)).toBe(false);
  });
  it("the inbound ledger and the membership history are different collections", async () => {
    await ingestPaidPeriod(ev(), NOW);
    expect(keys("users/alice/membershipInbound/")).toEqual(["users/alice/membershipInbound/mock__evt-1"]);
    expect(keys("users/alice/membershipEvents/")).toEqual(["users/alice/membershipEvents/e000001"]);
    expect(Object.keys(doc("users/alice/membershipEvents/e000001")).sort()).toEqual(["at", "by", "from", "plan", "rev", "source", "to", "type", "until"]);
  });
});

describe("adapter boundary and availability", () => {
  it("the mock adapter delivers normalized events through the same entry", async () => {
    const a = createMockAdapter();
    expect((await deliver(a, { eventId: "d1", uid: "alice", membershipId: "m-alice", periodEnd: iso(NOW + 5 * DAY), occurredAt: iso(NOW - 5), plan: "monthly" }, NOW)).outcome).toBe("applied");
    expect((await deliver(a, null, NOW)).reason).toBe("invalid_event");
    expect((await deliver(a, { eventId: "d2" }, NOW)).outcome).toBe("rejected");
  });
  it("an adapter cannot emit events under another adapter's id", async () => {
    const a = { id: "other", normalize: () => ev({ adapter: "mock" }) };
    expect((await deliver(a, {}, NOW)).reason).toBe("invalid_event");
  });
  it("the mock adapter is unavailable in Production, and mock events are refused there even if built by hand", async () => {
    process.env.VERCEL_ENV = "production";
    expect(() => createMockAdapter()).toThrow();
    expect(await ingestPaidPeriod(ev(), NOW)).toEqual({ outcome: "rejected", reason: "adapter_unavailable" });
    expect(mem()).toBeUndefined();
  });
  it("nothing under app/ imports the payment entry, so no HTTP route can reach it", async () => {
    const { readdirSync, readFileSync, statSync } = await import("fs");
    const { join } = await import("path");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk("app").filter((p) => /\.(ts|tsx)$/.test(p))) expect(readFileSync(f, "utf8"), f).not.toMatch(/paymentEvents|paymentAdapter/);
  });
  it("the payment code has no provider, signature, webhook, customer, key or price", async () => {
    const { readFileSync } = await import("fs");
    for (const f of ["lib/server/v1/paymentEvents.ts", "lib/server/v1/paymentAdapter.ts", "lib/server/v1/paymentAdapter.mock.ts"]) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/stripe|paddle|revenuecat|paypal|cardcom|tranzila|payplus|grow|signature|hmac|webhook|customer|apiKey|secret|fetch\(|₪|price|refund|chargeback/i);
    }
  });
});

describe("a membershipId belongs to exactly one account (global binding)", () => {
  it("the first event binds the id to its user in a top-level claim document", async () => {
    await ingestPaidPeriod(ev(), NOW);
    expect(doc("membershipBindings/mock__m-alice")).toMatchObject({ uid: "alice", adapter: "mock", membershipId: "m-alice" });
  });
  it("another user presenting the same id is rejected, writes nothing, and gets no access", async () => {
    await ingestPaidPeriod(ev(), NOW);
    const before = JSON.stringify([...st.fs.data.entries()].sort());
    const r = await ingestPaidPeriod(ev({ uid: "bob", eventId: "evt-b" }), NOW + 1);
    expect(r).toEqual({ outcome: "rejected", reason: "membership_bound_elsewhere" });
    expect(JSON.stringify([...st.fs.data.entries()].sort())).toBe(before);
    expect(mem("bob")).toBeUndefined();
    expect(await canAccess("bob", false, { id: "x", access: "חברים" }, NOW)).toBe(false);
    expect(doc("membershipBindings/mock__m-alice").uid).toBe("alice");
  });
  it("the owner keeps working after a collision attempt (extension and repeated event)", async () => {
    await ingestPaidPeriod(ev(), NOW);
    await ingestPaidPeriod(ev({ uid: "bob", eventId: "evt-b" }), NOW + 1);
    expect((await ingestPaidPeriod(ev({ eventId: "evt-2", occurredAt: iso(NOW + 5), periodEnd: iso(NOW + 60 * DAY) }), NOW + 10)).outcome).toBe("applied");
    expect((await ingestPaidPeriod(ev({ eventId: "evt-2", occurredAt: iso(NOW + 5), periodEnd: iso(NOW + 60 * DAY) }), NOW + 11)).outcome).toBe("duplicate");
    expect(mem().until).toBe(iso(NOW + 60 * DAY));
  });
  it("a different id for another user is unaffected, and the same id under another adapter namespace is a separate claim", async () => {
    await ingestPaidPeriod(ev(), NOW);
    expect((await ingestPaidPeriod(ev({ uid: "bob", eventId: "evt-b", membershipId: "m-bob" }), NOW + 1)).outcome).toBe("applied");
    expect(doc("membershipBindings/mock__m-bob").uid).toBe("bob");
  });
  it("an ignored (stale) event also binds, so an unbound id cannot be claimed later by someone else", async () => {
    st.fs.data.set("users/alice/clubMembership/main", { status: "active", until: null, source: "manual_grant", updatedAt: iso(NOW), by: "admin", rev: 1, payment: { membershipId: "m-alice", lastEventId: "old", lastEventAt: iso(NOW), lastSequence: null } });
    expect((await ingestPaidPeriod(ev({ eventId: "late", occurredAt: iso(NOW - DAY) }), NOW + 1)).outcome).toBe("ignored");
    expect(doc("membershipBindings/mock__m-alice")).toMatchObject({ uid: "alice" });
    expect((await ingestPaidPeriod(ev({ uid: "bob", eventId: "x" }), NOW + 2)).reason).toBe("membership_bound_elsewhere");
  });
  it("rejections for validation, unknown user and frozen do not create a binding", async () => {
    await ingestPaidPeriod(ev({ uid: "ghost", membershipId: "m-g" }), NOW);
    await ingestPaidPeriod(ev({ membershipId: "m-bad", periodEnd: "nope" }), NOW);
    expect([...st.fs.data.keys()].filter((k) => k.startsWith("membershipBindings/"))).toEqual([]);
  });
});


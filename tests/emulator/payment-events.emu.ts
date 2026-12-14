import { describe, it, expect, beforeAll } from "vitest";
import crypto from "node:crypto";

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString();
let admin: any, ingest: any, changeMembership: any, canAccess: any, db: FirebaseFirestore.Firestore;
const ev = (o: any = {}) => ({ adapter: "mock", eventId: "e", uid: "u1", membershipId: "m1", periodEnd: iso(Date.now() + 30 * DAY), occurredAt: iso(Date.now() - 1000), sequence: null, plan: "monthly", ...o });
const mem = async (u: string) => (await db.doc(`users/${u}/clubMembership/main`).get()).data() as any;
const col = async (p: string) => (await db.collection(p).get()).docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Run this only against the Firestore emulator");
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ type: "service_account", project_id: "demo-wingpact-dev", private_key_id: "x", private_key: privateKey, client_email: "e2e@demo-wingpact-dev.iam.gserviceaccount.com", client_id: "1" });
  delete process.env.VERCEL_ENV;
  const mod = await import("@/lib/firebase/admin");
  mod.getAdminApp(); admin = mod.admin;
  ({ ingestPaidPeriod: ingest } = await import("@/lib/server/v1/paymentEvents"));
  ({ changeMembership } = await import("@/lib/server/v1/membership"));
  ({ canAccess } = await import("@/lib/server/v1/content"));
  db = admin.firestore();
  for (const u of ["u1", "u2", "u3"]) await db.doc(`users/${u}`).set({ displayName: u });
});

describe("payment events against real Firestore transactions", () => {
  it("first payment, then an extension", async () => {
    expect((await ingest(ev({ eventId: "first" }))).outcome).toBe("applied");
    const a = await mem("u1");
    expect(a).toMatchObject({ status: "active", source: "payment", rev: 1 });
    expect((await ingest(ev({ eventId: "second", periodEnd: iso(Date.now() + 60 * DAY), occurredAt: iso(Date.now()) }))).outcome).toBe("applied");
    expect((await mem("u1")).rev).toBe(2);
    expect((await col("users/u1/membershipEvents")).map((e) => e.id)).toEqual(["e000001", "e000002"]);
  });
  it("ten parallel deliveries of the same event apply exactly once", async () => {
    const e = ev({ uid: "u2", membershipId: "m2", eventId: "same", periodEnd: iso(Date.now() + 30 * DAY) });
    const rs = await Promise.all(Array.from({ length: 10 }, () => ingest(e)));
    expect(rs.filter((r: any) => r.outcome === "applied")).toHaveLength(1);
    expect(rs.filter((r: any) => r.outcome === "duplicate")).toHaveLength(9);
    expect((await col("users/u2/membershipEvents"))).toHaveLength(1);
    expect((await col("users/u2/membershipInbound"))).toHaveLength(1);
    expect((await mem("u2")).rev).toBe(1);
  });
  it("parallel different events, in scrambled arrival order, never shorten the period and end at the latest one", async () => {
    const base = Date.now();
    const events = [1, 2, 3, 4, 5, 6].map((n) => ev({ uid: "u3", membershipId: "m3", eventId: "p" + n, occurredAt: iso(base - 100000 + n * 1000), periodEnd: iso(base + n * 10 * DAY), sequence: n }));
    const shuffled = [events[3], events[0], events[5], events[2], events[1], events[4]];
    const rs = await Promise.all(shuffled.map((e) => ingest(e)));
    const m = await mem("u3");
    expect(m.until).toBe(events[5].periodEnd);
    expect(m.payment.lastSequence).toBe(6);
    const applied = rs.filter((r: any) => r.outcome === "applied").length, ignored = rs.filter((r: any) => r.outcome === "ignored").length;
    expect(applied + ignored).toBe(6); expect(applied).toBeGreaterThanOrEqual(1);
    const ends = (await col("users/u3/membershipEvents")).sort((a, b) => a.rev - b.rev).map((e) => Date.parse(e.until));
    expect(ends).toEqual([...ends].sort((a, b) => a - b));                     // history only ever moves forward
    expect((await col("users/u3/membershipInbound"))).toHaveLength(6);
    expect(m.rev).toBe(applied);
  });
  it("a late older event is ignored and an event from before a revoke does not resurrect", async () => {
    const r = await ingest(ev({ eventId: "late", occurredAt: iso(Date.now() - 10 * DAY), periodEnd: iso(Date.now() + 90 * DAY) }));
    expect(r).toEqual({ outcome: "ignored", reason: "stale_event" });
    await changeMembership("u1", { type: "revoke" }, "admin1");
    expect((await ingest(ev({ eventId: "pre-revoke", occurredAt: iso(Date.now() - 1000), periodEnd: iso(Date.now() + 90 * DAY) }))).reason).toBe("superseded_by_revoke");
    expect((await mem("u1")).status).toBe("revoked");
  });
  it("users are isolated and purchase documents survive everything", async () => {
    await db.doc("users/u2/clubPurchases/course-1").set({ grantedAt: iso(Date.now()), by: "admin1" });
    await Promise.all([ingest(ev({ uid: "u2", membershipId: "m2", eventId: "iso-a", periodEnd: iso(Date.now() + 120 * DAY), occurredAt: iso(Date.now()) })), ingest(ev({ uid: "u1", membershipId: "m1", eventId: "iso-b", occurredAt: iso(Date.now()), periodEnd: iso(Date.now() + 40 * DAY) }))]);
    expect((await db.doc("users/u2/clubPurchases/course-1").get()).exists).toBe(true);
    expect(await canAccess("u2", false, { id: "course-1", access: "רכישה נפרדת" })).toBe(true);
    expect((await col("users/u2/membershipInbound")).map((x) => x.eventId).sort()).toEqual(["iso-a", "same"]);
  });
  it("parallel first events for two DIFFERENT users with the same membershipId: exactly one account is bound and paid", async () => {
    for (const u of ["c1", "c2", "c3", "c4"]) await db.doc(`users/${u}`).set({ displayName: u });
    const mk = (uid: string, n: number) => ev({ uid, membershipId: "shared-m", eventId: "x" + uid + n });
    const rs = await Promise.all([mk("c1", 1), mk("c2", 1), mk("c3", 1), mk("c4", 1), mk("c1", 2), mk("c2", 2)].map((e) => ingest(e)));
    const applied = rs.filter((r: any) => r.outcome === "applied");
    expect(applied.length).toBeGreaterThanOrEqual(1);
    const bound = (await db.doc("membershipBindings/mock__shared-m").get()).data() as any;
    const paid: string[] = [];
    for (const u of ["c1", "c2", "c3", "c4"]) { const m = await mem(u); if (m?.source === "payment") paid.push(u); }
    expect(paid).toEqual([bound.uid]);
    expect(rs.filter((r: any) => r.reason === "membership_bound_elsewhere").length).toBeGreaterThanOrEqual(3);
    for (const u of ["c1", "c2", "c3", "c4"].filter((x) => x !== bound.uid)) expect(await mem(u)).toBeUndefined();
  });
  it("parallel repeats of the owner's event after the claim stay one application", async () => {
    await db.doc("users/c5").set({ displayName: "c5" });
    const e = ev({ uid: "c5", membershipId: "m-c5", eventId: "rep" });
    const rs = await Promise.all(Array.from({ length: 8 }, () => ingest(e)));
    expect(rs.filter((r: any) => r.outcome === "applied")).toHaveLength(1);
    expect((await mem("c5")).rev).toBe(1);
  });
});

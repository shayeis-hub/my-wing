import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  authorizeFeature, evaluateEntitlements, isGrantInForce, snapshotHas, deriveLegacyGrants, shadowCompare,
  legacyGrandfatheredServer, legacyServerPremium, legacyClientLocked,
  type Grant, type LegacyUserDoc, type LegacyContext,
} from "@/contracts/entitlements/v1";

const NOW = new Date("2027-02-10T12:00:00.000Z");
const g = (o: Partial<Grant> & Pick<Grant, "sourceId" | "features">): Grant => ({
  kind: "admin_grant", status: "active", validFrom: null, validUntil: null, policyVersion: 1, revision: 1, ...o,
});
const days = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

describe("evaluateEntitlements / authorizeFeature (spec 08 E02, E06)", () => {
  it("E-01 community subscription gives community + full Wingpact without any IAP", () => {
    const grants = [g({ sourceId: "community:s1", kind: "community_subscription", features: ["community", "wingpact_full"], validUntil: days(20) })];
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(true);
    expect(authorizeFeature(grants, "community", NOW).allowed).toBe(true);
  });
  it("E-02 community expired while a store subscription is active: Wingpact stays, community gone", () => {
    const grants = [
      g({ sourceId: "community:s1", kind: "community_subscription", features: ["community", "wingpact_full"], validUntil: days(-1) }),
      g({ sourceId: "store:apple:1", kind: "store_or_paid_subscription", features: ["wingpact_full"], validUntil: days(10) }),
    ];
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(true);
    expect(authorizeFeature(grants, "community", NOW).allowed).toBe(false);
  });
  it("E-03 store expired while community is active: both stay", () => {
    const grants = [
      g({ sourceId: "community:s1", features: ["community", "wingpact_full"], validUntil: days(10) }),
      g({ sourceId: "store:apple:1", features: ["wingpact_full"], validUntil: days(-5) }),
    ];
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(true);
    expect(authorizeFeature(grants, "community", NOW).allowed).toBe(true);
  });
  it("E-04 all subscriptions ended, a course purchase remains: course yes, tracking no", () => {
    const grants = [g({ sourceId: "community:s1", features: ["wingpact_full"], validUntil: days(-1) }), g({ sourceId: "purchase:c1", kind: "purchase", features: ["course:habits101"] })];
    expect(authorizeFeature(grants, "course:habits101", NOW).allowed).toBe(true);
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(false);
  });
  it("E-05 validUntil is exclusive: denied exactly at the boundary, allowed one ms before", () => {
    const grants = [g({ sourceId: "a", features: ["wingpact_full"], validUntil: NOW.toISOString() })];
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(false);
    expect(authorizeFeature(grants, "wingpact_full", new Date(NOW.getTime() - 1)).allowed).toBe(true);
  });
  it("E-06 a future source grants nothing before validFrom (start inclusive)", () => {
    const grants = [g({ sourceId: "a", features: ["wingpact_full"], validFrom: days(1) })];
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(false);
    expect(authorizeFeature(grants, "wingpact_full", new Date(days(1))).allowed).toBe(true);
  });
  it("E-07 an open-ended grant beside a bounded one keeps the feature open-ended", () => {
    const s = evaluateEntitlements([g({ sourceId: "a", features: ["wingpact_full"], validUntil: days(3) }), g({ sourceId: "b", features: ["wingpact_full"] })], NOW);
    expect(s.features.wingpact_full.until).toBeNull();
  });
  it("E-10 a revoked or ended source (e.g. dietitian link cut) grants nothing", () => {
    for (const status of ["revoked", "ended", "pending"] as const) {
      expect(authorizeFeature([g({ sourceId: "c", status, features: ["wingpact_full"] })], "wingpact_full", NOW).allowed).toBe(false);
    }
  });
  it("E-11 ordinary premium never yields coach tools", () => {
    expect(authorizeFeature([g({ sourceId: "a", features: ["wingpact_full"] })], "coach_tools", NOW)).toEqual({ allowed: false, reason: "no_matching_grant" });
  });
  it("E-13 two active subscriptions are a union, not a doubled entitlement", () => {
    const s = evaluateEntitlements([g({ sourceId: "a", features: ["wingpact_full"], validUntil: days(5) }), g({ sourceId: "b", features: ["wingpact_full"], validUntil: days(9) })], NOW);
    expect(Object.keys(s.features)).toEqual(["wingpact_full"]);
    expect(s.features.wingpact_full.until).toBe(days(9));
  });
  it("invalid dates, non-arrays and invalid clocks are a deny, never an allow", () => {
    expect(isGrantInForce(g({ sourceId: "x", features: ["wingpact_full"], validUntil: "not-a-date" }), NOW)).toBe(false);
    expect(authorizeFeature(null, "wingpact_full", NOW)).toEqual({ allowed: false, reason: "invalid_input" });
    expect(authorizeFeature([], "wingpact_full", new Date("x"))).toEqual({ allowed: false, reason: "invalid_input" });
  });
  it("nextTransitionAt is the earliest instant the answer can change; a stale snapshot is only a hint", () => {
    const s = evaluateEntitlements([g({ sourceId: "a", features: ["wingpact_full"], validUntil: days(5) }), g({ sourceId: "b", features: ["community"], validFrom: days(2) })], NOW, 7);
    expect(s.nextTransitionAt).toBe(days(2));
    expect(s.revision).toBe(7);
    expect(snapshotHas(s, "wingpact_full", new Date(days(6)))).toBe(false);
  });
});

// ---------- parity with today's behaviour ----------
const CFG_LEGACY = { grandfatheredUids: ["gf-uid"], legacyEmailTrust: true };
const ctxBase = (o: Partial<LegacyContext> = {}): LegacyContext => ({ uid: "u1", createdAtMs: NOW.getTime() - 40 * 86_400_000, config: { grandfatheredUids: [], legacyEmailTrust: true }, auth: { emailVerified: false, email: "x@example.com" }, ...o });

describe("named rights of existing Wingpact users are preserved (shadow == legacy)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  const cases: [string, LegacyUserDoc, Partial<LegacyContext>, { premium: boolean; locked: boolean }][] = [
    ["grandfathered by e-mail rule (legacy trust on)", { email: "shayeis@gmail.com" }, {}, { premium: true, locked: false }],
    ["grandfathered by UID only: server premium, but the CLIENT lock still keys on e-mail (finding F-1)", { email: "other@example.com" }, { uid: "gf-uid", config: CFG_LEGACY }, { premium: true, locked: true }],
    ["e-mail rule with trust off and unverified address is NOT premium", { email: "shayeis@gmail.com" }, { config: { legacyEmailTrust: false }, auth: { emailVerified: false, email: "shayeis@gmail.com" } }, { premium: false, locked: false }],
    ["e-mail rule with trust off and a verified address stays premium", { email: "shayeis@gmail.com" }, { config: { legacyEmailTrust: false }, auth: { emailVerified: true, email: "shayeis@gmail.com" } }, { premium: true, locked: false }],
    ["standalone store subscriber", { subscription: { plan: "premium", provider: "apple" } }, {}, { premium: true, locked: false }],
    ["cancelled subscriber still inside the paid period", { subscription: { plan: "premium", provider: "google", cancelPending: true, expiresAt: days(5) } }, {}, { premium: true, locked: false }],
    ["cancelled subscriber after the paid period (server: free; the client lock still ignores expiry)", { subscription: { plan: "premium", provider: "google", cancelPending: true, expiresAt: days(-1) } }, {}, { premium: false, locked: false }],
    ["dietitian client with coachAccess", { coachAccess: { active: true, coachId: "c1" } }, {}, { premium: true, locked: false }],
    ["former dietitian client (coachAccess deactivated) with trial restarted", { coachAccess: { active: false, coachId: "c1" }, trialStartsAt: days(-3) }, {}, { premium: false, locked: false }],
    ["book user before habit 1 is installed", { bookAccess: { active: true } }, {}, { premium: false, locked: false }],
    ["book user after habit 1 without a paying sponsor", { bookAccess: { active: true } }, { habit1InstalledAt: "2027-01-01T00:00:00Z" }, { premium: false, locked: true }],
    ["book rider with a paying sponsor after habit 1", { bookAccess: { active: true, grantedBy: "s1", sponsorPaying: true } }, { habit1InstalledAt: "2027-01-01T00:00:00Z" }, { premium: true, locked: false }],
    ["book rider whose sponsor stopped paying, after habit 1", { bookAccess: { active: true, grantedBy: "s1", sponsorPaying: false } }, { habit1InstalledAt: "2027-01-01T00:00:00Z" }, { premium: false, locked: true }],
    ["plain free user past the 21-day trial", {}, {}, { premium: false, locked: true }],
    ["plain free user inside the trial", {}, { createdAtMs: NOW.getTime() - 5 * 86_400_000 }, { premium: false, locked: false }],
  ];
  for (const [name, user, ctx, expected] of cases) {
    it(name, () => {
      const r = shadowCompare(user, ctxBase(ctx), NOW);
      expect(r.legacy).toEqual(expected);
      expect(r.next).toEqual(expected);
      expect(r.match).toBe(true);
    });
  }
  it("business (dietitian) tools follow the coach plan, and do not make the coach premium", () => {
    const u: LegacyUserDoc = { accountType: "business", coach: { active: true, plan: "basic", maxClients: 10, expiresAt: days(10) } };
    const grants = deriveLegacyGrants(u, ctxBase());
    expect(authorizeFeature(grants, "coach_tools", NOW).allowed).toBe(true);
    expect(authorizeFeature(grants, "wingpact_full", NOW).allowed).toBe(false);
    expect(authorizeFeature(deriveLegacyGrants({ ...u, coach: { ...u.coach!, expiresAt: days(-1) } }, ctxBase()), "coach_tools", NOW).allowed).toBe(false);
  });
  it("the dietitian client's access is NOT tied to the coach plan expiry today, and the report says so", () => {
    const r = shadowCompare({ coachAccess: { active: true, coachId: "c1" } }, ctxBase(), NOW);
    expect(r.divergences).toContain("coach_client_access_not_tied_to_coach_plan_expiry");
  });
});

describe("differential test over a broad matrix of user documents", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  it("the independent-grants model equals today's isPremium / isGrandfatheredServer / isTrialExpired on every combination", () => {
    const emails = ["shayeis@gmail.com", "SIVAN.ATI@gmail.com", "someone@example.com", ""];
    const plans = [undefined, "free", "premium", "grandfathered"];
    const expiries: unknown[] = [undefined, days(5), days(-5), "garbage", { toDate: () => new Date(days(3)) }, { toDate: () => new Date(days(-3)) }, { _seconds: Math.floor(NOW.getTime() / 1000) + 99999 }, { _seconds: 1 }, 42];
    const cancel = [false, true];
    const coachAccess = [undefined, { active: true, coachId: "c" }, { active: false, coachId: "c" }];
    const book = [undefined, { active: true }, { active: false }, { active: true, grantedBy: "s", sponsorPaying: true }, { active: true, grantedBy: "s", sponsorPaying: false }, { active: false, grantedBy: "s", sponsorPaying: true }];
    const cfgs = [undefined, { legacyEmailTrust: true }, { legacyEmailTrust: false }, { grandfatheredUids: ["u1"], legacyEmailTrust: false }, { grandfatheredUids: "nope" }];
    const auths = [{ emailVerified: true, email: "shayeis@gmail.com" }, { emailVerified: false, email: "shayeis@gmail.com" }, null];
    const trials = [undefined, days(-3), days(-30), "bad-date"];
    const created = [null, NOW.getTime() - 5 * 86_400_000, NOW.getTime() - 60 * 86_400_000];
    const habit1 = [null, "2027-01-02T00:00:00Z"];
    let n = 0, bad: string[] = [];
    for (const email of emails) for (const plan of plans) for (const exp of expiries) for (const cp of cancel)
      for (const ca of coachAccess) for (const ba of book) {
        for (const [ci, cfg] of cfgs.entries()) for (const auth of auths) {
          if (ci > 2 && (ba !== undefined || ca !== undefined)) continue; // keep the matrix bounded
          const user: LegacyUserDoc = { email, subscription: plan ? { plan, cancelPending: cp, expiresAt: exp } : undefined, coachAccess: ca, bookAccess: ba };
          const r = shadowCompare(user, ctxBase({ uid: "u1", config: cfg as never, auth }), NOW);
          n++;
          if (!r.match) bad.push(JSON.stringify({ user, cfg, auth, r: [r.legacy, r.next] }));
        }
      }
    for (const email of emails) for (const plan of plans) for (const t of trials) for (const c of created) for (const ba of book) for (const h of habit1) {
      const user: LegacyUserDoc = { email, subscription: plan ? { plan } : undefined, bookAccess: ba, trialStartsAt: t };
      const r = shadowCompare(user, ctxBase({ createdAtMs: c, habit1InstalledAt: h }), NOW);
      n++;
      if (!r.match) bad.push(JSON.stringify({ user, c, h, r: [r.legacy, r.next] }));
    }
    expect(bad.slice(0, 3)).toEqual([]);
    expect(n).toBeGreaterThan(5000);
  });
});

// ---------- the pure grandfather rule equals the real server function ----------
const adminState: { cfg: unknown; rec: unknown } = { cfg: {}, rec: null };
vi.mock("@/lib/firebase/admin", () => ({
  getAdminApp: () => undefined,
  admin: {
    firestore: () => ({ doc: () => ({ get: async () => ({ data: () => adminState.cfg }) }) }),
    auth: () => ({ getUser: async () => adminState.rec }),
  },
}));

describe("legacyGrandfatheredServer equals lib/server/entitlements.isGrandfatheredServer", () => {
  it("over config, verification and address combinations", async () => {
    const { isGrandfatheredServer } = await import("@/lib/server/entitlements");
    const cfgs = [{}, { legacyEmailTrust: true }, { legacyEmailTrust: false }, { grandfatheredUids: ["u1"] }, { grandfatheredUids: ["u1"], legacyEmailTrust: false }, { grandfatheredUids: "x", legacyEmailTrust: false }];
    const emails = ["shayeis@gmail.com", "reutnatu@gmail.com", "x@y.com", ""];
    const recs = [null, { emailVerified: true, email: "shayeis@gmail.com" }, { emailVerified: false, email: "shayeis@gmail.com" }, { emailVerified: true, email: "other@y.com" }];
    for (const cfg of cfgs) for (const email of emails) for (const rec of recs) {
      adminState.cfg = cfg; adminState.rec = rec;
      const real = await isGrandfatheredServer("u1", email);
      const pure = legacyGrandfatheredServer("u1", email, cfg as never, rec as never);
      expect(pure, JSON.stringify({ cfg, email, rec })).toBe(real);
    }
  });
});

// make the exports used by name above referenced (guards against dead helpers)
void legacyServerPremium; void legacyClientLocked;

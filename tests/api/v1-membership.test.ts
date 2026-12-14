import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "admin1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

import { membershipAccess, transition, changeMembership, addMonthsUtc, TRIAL_DAYS, type MembershipDoc } from "@/lib/server/v1/membership";
import { canAccess, membershipGrantActive } from "@/lib/server/v1/content";

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const grants = () => import("@/app/api/v1/admin/grants/route");
const meGet = () => import("@/app/api/v1/me/membership/route");
const meCancel = () => import("@/app/api/v1/me/membership/cancel/route");
const DAY = 86400000, T = Date.parse("2026-12-14T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const doc = (p: string) => st.fs.data.get(p) as any;
const events = (uid: string) => [...st.fs.data.keys()].filter((k) => k.startsWith(`users/${uid}/membershipEvents/`)).sort().map((k) => ({ id: k.split("/").pop(), ...(st.fs.data.get(k) as any) }));
const chg = (uid: string, a: any, now = T, by = "admin1") => changeMembership(uid, a, by, now);

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: "מנהל" } : { displayName: u });
  as("admin1");
});

describe("legacy documents keep their exact meaning", () => {
  // the old rule, copied verbatim, as the reference
  const old = (d: any, nowMs: number) => { if (!d || d.status !== "active") return false; if (!d.until) return true; const t = Date.parse(d.until); return Number.isFinite(t) && t > nowMs; };
  it("membershipAccess agrees with the previous rule on every legacy shape", () => {
    const cases: any[] = [undefined, {}, { status: "active" }, { status: "active", until: null }, { status: "active", until: iso(T + DAY) }, { status: "active", until: iso(T - DAY) },
      { status: "active", until: "garbage" }, { status: "revoked" }, { status: "revoked", until: iso(T + DAY) }, { status: "weird" }, { status: "active", until: iso(T) }];
    for (const c of cases) expect(membershipGrantActive(c, T), JSON.stringify(c)).toBe(old(c, T));
  });
});

describe("14-day trial", () => {
  it("is active for exactly 14 days and then not", () => {
    const r = transition(undefined, { type: "startTrial", plan: "monthly" }, T, "alice");
    if (!r.ok) throw new Error(r.code);
    expect(TRIAL_DAYS).toBe(14);
    expect(r.next).toMatchObject({ status: "trialing", source: "trial", plan: "monthly", trialEndsAt: iso(T + 14 * DAY) });
    expect(membershipAccess(r.next, T + 14 * DAY - 1)).toMatchObject({ active: true, state: "trialing" });
    expect(membershipAccess(r.next, T + 14 * DAY)).toMatchObject({ active: false, state: "expired", reason: "trial_ended" });
  });
  it("only once per account: an existing membership document blocks a new trial; bad plans are refused", async () => {
    expect((await chg("alice", { type: "startTrial", plan: "monthly" })).ok).toBe(true);
    expect(await chg("alice", { type: "startTrial" })).toEqual({ ok: false, code: "trial_unavailable" });
    expect(await chg("bob", { type: "startTrial", plan: "weekly" })).toEqual({ ok: false, code: "invalid_plan" });
    await chg("bob", { type: "revoke" });
    expect(await chg("bob", { type: "startTrial" })).toEqual({ ok: false, code: "trial_unavailable" });
  });
  it("cancelling during a trial keeps access until the trial ends, with no conversion", async () => {
    await chg("alice", { type: "startTrial" });
    expect((await chg("alice", { type: "requestCancel" }, T + DAY)).ok).toBe(true);
    expect(membershipAccess(doc("users/alice/clubMembership/main"), T + 13 * DAY)).toMatchObject({ active: true, state: "cancel_pending" });
    expect(membershipAccess(doc("users/alice/clubMembership/main"), T + 14 * DAY).active).toBe(false);
  });
});

describe("access until the end of the paid period, cancel and undo", () => {
  const paid = (extra: any = {}) => chg("alice", { type: "grant", source: "payment", plan: "yearly", until: iso(T + 30 * DAY), ...extra });
  it("a cancel request stops renewal but keeps access to the last paid moment", async () => {
    await paid();
    const r = await chg("alice", { type: "requestCancel" }, T + 5 * DAY);
    expect(r.ok).toBe(true);
    const d = doc("users/alice/clubMembership/main");
    expect(membershipAccess(d, T + 29 * DAY)).toMatchObject({ active: true, state: "cancel_pending", accessUntil: iso(T + 30 * DAY) });
    expect(membershipAccess(d, T + 30 * DAY)).toMatchObject({ active: false, state: "expired" });
  });
  it("the request can be withdrawn before the end, not after, and not twice", async () => {
    await paid();
    await chg("alice", { type: "requestCancel" }, T + DAY);
    expect(await chg("alice", { type: "requestCancel" }, T + 2 * DAY)).toEqual({ ok: false, code: "already_cancel_requested" });
    expect((await chg("alice", { type: "undoCancel" }, T + 3 * DAY)).ok).toBe(true);
    expect(membershipAccess(doc("users/alice/clubMembership/main"), T + 4 * DAY)).toMatchObject({ active: true, state: "active" });
    expect(await chg("alice", { type: "undoCancel" }, T + 4 * DAY)).toEqual({ ok: false, code: "no_cancel_request" });
    await chg("alice", { type: "requestCancel" }, T + 5 * DAY);
    expect(await chg("alice", { type: "undoCancel" }, T + 31 * DAY)).toEqual({ ok: false, code: "period_ended" });
  });
  it("nothing to cancel without an active period or without an end date", async () => {
    expect(await chg("bob", { type: "requestCancel" })).toEqual({ ok: false, code: "no_active_membership" });
    await chg("bob", { type: "grant", source: "manual_grant" });
    expect(await chg("bob", { type: "requestCancel" })).toEqual({ ok: false, code: "nothing_to_cancel" });
  });
  it("a payment or gift grant needs a future end date (coverage); a manual grant may have none", () => {
    expect(transition(undefined, { type: "grant", source: "payment", until: null }, T, "a")).toEqual({ ok: false, code: "coverage_required" });
    expect(transition(undefined, { type: "grant", source: "gift", until: iso(T - DAY) }, T, "a")).toEqual({ ok: false, code: "coverage_required" });
    expect(transition(undefined, { type: "grant", source: "trial" as any }, T, "a")).toEqual({ ok: false, code: "invalid_source" });
    expect(transition(undefined, { type: "grant", source: "manual_grant", until: "nope" }, T, "a")).toEqual({ ok: false, code: "invalid_until" });
    expect(transition(undefined, { type: "grant", source: "manual_grant" }, T, "a").ok).toBe(true);
  });
  it("a new paid period clears a pending cancel request", async () => {
    await paid(); await chg("alice", { type: "requestCancel" }, T + DAY);
    await chg("alice", { type: "grant", source: "payment", plan: "yearly", until: iso(T + 60 * DAY) }, T + 2 * DAY);
    expect(doc("users/alice/clubMembership/main").cancelRequestedAt).toBeNull();
  });
});

describe("freeze (model and validation only)", () => {
  const active = () => chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(T + 400 * DAY) });
  it("a frozen membership is never active, even with a paid period still ahead", async () => {
    await active();
    expect((await chg("alice", { type: "freeze", endsAt: iso(T + 30 * DAY) }, T + DAY)).ok).toBe(true);
    const d = doc("users/alice/clubMembership/main");
    expect(membershipAccess(d, T + 2 * DAY)).toMatchObject({ active: false, state: "frozen" });
    expect(membershipAccess(d, T + 30 * DAY - 1).active).toBe(false);
  });
  it("the maximum is six months: exactly six is accepted, more is refused, past and garbage are refused", async () => {
    await active();
    expect(await chg("alice", { type: "freeze", endsAt: iso(addMonthsUtc(T, 6) + 1) })).toEqual({ ok: false, code: "freeze_too_long" });
    expect(await chg("alice", { type: "freeze", endsAt: iso(T - 1) })).toEqual({ ok: false, code: "invalid_freeze" });
    expect(await chg("alice", { type: "freeze", endsAt: "x" })).toEqual({ ok: false, code: "invalid_freeze" });
    expect((await chg("alice", { type: "freeze", endsAt: iso(addMonthsUtc(T, 6)) })).ok).toBe(true);
  });
  it("a stored freeze longer than six months fails closed", () => {
    const d: MembershipDoc = { status: "frozen", source: "payment", until: iso(T + 900 * DAY), freeze: { startedAt: iso(T), endsAt: iso(addMonthsUtc(T, 6) + 1000) } };
    expect(membershipAccess(d, T + 400 * DAY)).toMatchObject({ active: false, reason: "invalid_freeze" });
    expect(membershipAccess({ status: "frozen", freeze: null } as any, T).active).toBe(false);
  });
  it("only an active paid or granted membership can be frozen; trials and expired ones cannot", async () => {
    expect(await chg("bob", { type: "freeze", endsAt: iso(T + DAY) })).toEqual({ ok: false, code: "cannot_freeze" });
    await chg("bob", { type: "startTrial" });
    expect(await chg("bob", { type: "freeze", endsAt: iso(T + DAY) })).toEqual({ ok: false, code: "cannot_freeze" });
  });
  it("access returns automatically after the freeze only when a paid or gifted period covers it", () => {
    const mk = (source: any, until: string | null): MembershipDoc => ({ status: "frozen", source, until, freeze: { startedAt: iso(T), endsAt: iso(T + 30 * DAY) } });
    expect(membershipAccess(mk("payment", iso(T + 90 * DAY)), T + 31 * DAY)).toMatchObject({ active: true, reason: "freeze_ended_covered" });
    expect(membershipAccess(mk("gift", iso(T + 90 * DAY)), T + 31 * DAY).active).toBe(true);
    expect(membershipAccess(mk("manual_grant", iso(T + 90 * DAY)), T + 31 * DAY)).toMatchObject({ active: false, reason: "freeze_ended_uncovered" });
    expect(membershipAccess(mk("payment", iso(T + 20 * DAY)), T + 31 * DAY).active).toBe(false);
    expect(membershipAccess(mk("payment", null), T + 31 * DAY).active).toBe(false);
    expect(membershipAccess(mk(undefined, iso(T + 90 * DAY)), T + 31 * DAY).active).toBe(false);
  });
  it("unfreeze is explicit and still needs coverage to mean access", async () => {
    await active(); await chg("alice", { type: "freeze", endsAt: iso(T + 30 * DAY) }, T + DAY);
    expect(await chg("bob", { type: "unfreeze" })).toEqual({ ok: false, code: "not_frozen" });
    expect((await chg("alice", { type: "unfreeze" }, T + 2 * DAY)).ok).toBe(true);
    expect(membershipAccess(doc("users/alice/clubMembership/main"), T + 3 * DAY).active).toBe(true);
  });
});

describe("membership events", () => {
  it("every transition appends one numbered event in the same step; failed ones append nothing; history is never overwritten", async () => {
    await chg("alice", { type: "startTrial", plan: "monthly" }, T);
    await chg("alice", { type: "requestCancel" }, T + DAY);
    await chg("alice", { type: "undoCancel" }, T + 2 * DAY);
    await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(T + 40 * DAY) }, T + 3 * DAY);
    await chg("alice", { type: "freeze", endsAt: iso(T + 20 * DAY) }, T + 4 * DAY);
    await chg("alice", { type: "unfreeze" }, T + 5 * DAY);
    await chg("alice", { type: "revoke" }, T + 6 * DAY);
    const failed = await chg("alice", { type: "undoCancel" }, T + 7 * DAY);
    expect(failed.ok).toBe(false);
    await chg("alice", { type: "grant", source: "gift", until: iso(T + 90 * DAY) }, T + 8 * DAY);
    const ev = events("alice");
    expect(ev.map((e) => e.type)).toEqual(["trial_started", "cancel_requested", "cancel_undone", "granted", "frozen", "unfrozen", "revoked", "granted"]);
    expect(ev.map((e) => e.id)).toEqual(["e000001", "e000002", "e000003", "e000004", "e000005", "e000006", "e000007", "e000008"]);
    expect(ev[0]).toMatchObject({ from: "none", to: "trialing", source: "trial", by: "admin1", at: iso(T) });
    expect(ev[1]).toMatchObject({ from: "trialing", to: "cancel_pending" });
    expect(ev[3]).toMatchObject({ source: "payment", plan: "monthly", until: iso(T + 40 * DAY) });
    expect(ev[6]).toMatchObject({ from: "active", to: "revoked" });
    expect(doc("users/alice/clubMembership/main").rev).toBe(8);
  });
  it("events hold no content or personal data: only ids, states, source, plan and dates", async () => {
    await chg("alice", { type: "grant", source: "manual_grant", until: iso(T + DAY) });
    expect(Object.keys(events("alice")[0]).sort()).toEqual(["at", "by", "from", "id", "plan", "rev", "source", "to", "type", "until"]);
  });
  it("two concurrent changes cannot write the same event number", async () => {
    await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(T + 90 * DAY) });
    const [a, b] = await Promise.all([chg("alice", { type: "requestCancel" }, T + DAY), chg("alice", { type: "requestCancel" }, T + DAY)]);
    expect(events("alice").map((e) => e.id)).toEqual([...new Set(events("alice").map((e) => e.id))]);
    expect([a.ok, b.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
  });
});

describe("existing /admin/grants stays compatible", () => {
  const post = async (body: any) => { as("admin1"); const r = await (await grants()).POST(req("POST", body)); return { r, j: await r.json() }; };
  it("writes the same legacy fields, plus source and an event; revoke works; canAccess agrees", async () => {
    expect((await post({ uid: "alice", type: "membership", active: true, until: iso(Date.now() + 5 * DAY) })).r.status).toBe(200);
    const d = doc("users/alice/clubMembership/main");
    expect(d).toMatchObject({ status: "active", source: "manual_grant", plan: null, by: "admin1" });
    expect(typeof d.until).toBe("string"); expect(typeof d.updatedAt).toBe("string");
    expect(await canAccess("alice", false, { id: "c1", access: "חברים" })).toBe(true);
    expect(events("alice")).toHaveLength(1);
    expect((await post({ uid: "alice", type: "membership", active: false })).r.status).toBe(200);
    expect(doc("users/alice/clubMembership/main")).toMatchObject({ status: "revoked" });
    expect(await canAccess("alice", false, { id: "c1", access: "חברים" })).toBe(false);
    expect(events("alice").map((e) => e.type)).toEqual(["granted", "revoked"]);
  });
  it("without until it is indefinite exactly as before; gift needs coverage; payment cannot be set by an admin", async () => {
    expect((await post({ uid: "alice", type: "membership", active: true })).r.status).toBe(200);
    expect(await canAccess("alice", false, { id: "c1", access: "חברים" })).toBe(true);
    expect((await post({ uid: "bob", type: "membership", active: true, source: "payment", until: iso(Date.now() + DAY) })).r.status).toBe(400);
    expect((await post({ uid: "bob", type: "membership", active: true, source: "gift" })).r.status).toBe(400);
    expect((await post({ uid: "bob", type: "membership", active: true, source: "gift", plan: "yearly", until: iso(Date.now() + DAY) })).r.status).toBe(200);
    expect((await post({ uid: "bob", type: "membership", active: true, plan: "weekly" })).r.status).toBe(400);
    expect(doc("users/bob/clubMembership/main")).toMatchObject({ source: "gift", plan: "yearly" });
  });
  it("is still unavailable in Production and for non-admins", async () => {
    process.env.VERCEL_ENV = "production";
    expect((await post({ uid: "alice", type: "membership", active: true })).r.status).toBe(404);
    delete process.env.VERCEL_ENV;
    as("alice"); expect((await (await grants()).POST(req("POST", { uid: "alice", type: "membership", active: true }))).status).toBe(403);
  });
  it("purchase grants are untouched", async () => {
    await post({ uid: "alice", type: "purchase", contentId: "book-1", active: true });
    expect(doc("users/alice/clubPurchases/book-1")).toBeTruthy();
    expect(events("alice")).toHaveLength(0);
  });
});

describe("separately sold items survive every membership state", () => {
  const states: Record<string, () => Promise<unknown>> = {
    revoked: () => chg("alice", { type: "revoke" }),
    "cancelled and ended": async () => { await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(Date.now() + 1000) }, Date.now()); await chg("alice", { type: "requestCancel" }, Date.now()); st.fs.data.set("users/alice/clubMembership/main", { ...doc("users/alice/clubMembership/main"), until: iso(Date.now() - 1000) }); },
    expired: async () => { st.fs.data.set("users/alice/clubMembership/main", { status: "active", until: iso(Date.now() - DAY), source: "payment" }); },
    frozen: async () => { await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(Date.now() + 100 * DAY) }, Date.now()); await chg("alice", { type: "freeze", endsAt: iso(Date.now() + 30 * DAY) }, Date.now()); },
    "trial ended": async () => { st.fs.data.set("users/alice/clubMembership/main", { status: "trialing", trialEndsAt: iso(Date.now() - DAY) }); },
    "no membership at all": async () => {},
  };
  for (const [name, setup] of Object.entries(states)) {
    it(`${name}: purchases and free content stay open, members-only content is closed`, async () => {
      st.fs.data.set("users/alice/clubPurchases/course-1", { grantedAt: iso(T), by: "admin1" });
      await setup();
      expect(await canAccess("alice", false, { id: "course-1", access: "רכישה נפרדת" })).toBe(true);
      expect(await canAccess("alice", false, { id: "book-2", access: "רכישה נפרדת" })).toBe(false);
      expect(await canAccess("alice", false, { id: "free-1", access: "חינם" })).toBe(true);
      expect(await canAccess("alice", false, { id: "m-1", access: "חברים" })).toBe(false);
    });
  }
  it("no membership transition ever reads or writes clubPurchases", async () => {
    st.fs.data.set("users/alice/clubPurchases/course-1", { grantedAt: iso(T), by: "admin1" });
    const before = JSON.stringify(doc("users/alice/clubPurchases/course-1"));
    for (const a of [{ type: "grant", source: "payment", plan: "yearly", until: iso(T + 40 * DAY) }, { type: "requestCancel" }, { type: "undoCancel" }, { type: "freeze", endsAt: iso(T + 10 * DAY) }, { type: "unfreeze" }, { type: "revoke" }] as any[]) await chg("alice", a, T);
    expect(JSON.stringify(doc("users/alice/clubPurchases/course-1"))).toBe(before);
    expect([...st.fs.data.keys()].filter((k) => k.includes("clubPurchases")).length).toBe(1);
  });
});

describe("member endpoints", () => {
  const get = async (uid: string | null) => { as(uid); const r = await (await meGet()).GET(req("GET")); return { r, j: await r.json() }; };
  const cancel = async (uid: string, requested: any) => { as(uid); const r = await (await meCancel()).PUT(req("PUT", { requested })); return { r, j: await r.json() }; };
  it("shows only the caller's own state, with no price, no history and no other users", async () => {
    expect((await get(null)).r.status).toBe(401);
    await chg("alice", { type: "grant", source: "payment", plan: "yearly", until: iso(Date.now() + 10 * DAY) });
    const a = await get("alice"), b = await get("bob");
    expect(a.j).toMatchObject({ state: "active", active: true, plan: "yearly", source: "payment", cancelRequested: false });
    expect(b.j).toMatchObject({ state: "none", active: false, plan: null, source: null });
    expect(Object.keys(a.j).sort()).toEqual(["accessUntil", "active", "cancelRequested", "plan", "requestId", "source", "state", "trialEndsAt"]);
    expect(JSON.stringify(a.j)).not.toMatch(/price|amount|admin1|rev/i);
  });
  it("cancel and undo work for the caller only, with clear refusals", async () => {
    await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(Date.now() + 10 * DAY) });
    expect((await cancel("alice", "yes")).r.status).toBe(400);
    expect((await cancel("bob", true)).r.status).toBe(409);
    const c = await cancel("alice", true);
    expect(c.r.status).toBe(200); expect(c.j).toMatchObject({ state: "cancel_pending", cancelRequested: true, active: true });
    expect((await cancel("alice", true)).r.status).toBe(409);
    expect((await cancel("alice", false)).j).toMatchObject({ state: "active", cancelRequested: false });
    expect(events("bob")).toHaveLength(0);
  });
  it("the write endpoint is closed in Production", async () => {
    process.env.VERCEL_ENV = "production";
    await chg("alice", { type: "grant", source: "payment", plan: "monthly", until: iso(Date.now() + 10 * DAY) });
    expect((await cancel("alice", true)).r.status).toBe(404);
    expect((await get("alice")).r.status).toBe(200);
  });
});

describe("no price, provider or network in the membership code", () => {
  it("contains none", async () => {
    const { readFileSync } = await import("fs");
    for (const f of ["lib/server/v1/membership.ts", "app/api/v1/me/membership/route.ts", "app/api/v1/me/membership/cancel/route.ts"]) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/₪|price|amount|מחיר|\b49\b|stripe|paddle|revenuecat|paypal|cardcom|tranzila|fetch\(|apiKey|secret|refund|charge/i);
    }
  });
});

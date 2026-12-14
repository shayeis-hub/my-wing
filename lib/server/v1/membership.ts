import { admin, getAdminApp } from "@/lib/firebase/admin";

/**
 * Club membership model (provider-neutral). NO billing provider, price, charge, refund or auto-renewal exists here.
 *
 * State lives in users/{uid}/clubMembership/main (the legacy document, extended with optional fields; documents
 * written before this model {status:"active"|"revoked", until, updatedAt, by} keep their exact old meaning).
 * History lives in users/{uid}/membershipEvents/{eNNNNNN}: append-only, written in the same transaction as the
 * state change, never updated or deleted. (Not named clubMembership*: the roster reads that collection group.)
 *
 * Statuses: "active" (legacy + paid/granted), "trialing", "frozen", "revoked". Everything else fails closed.
 * Derived states (membershipAccess): none | trialing | active | cancel_pending | frozen | expired | revoked.
 *
 * Product rules encoded here (decided): 14-day trial; plans are identifiers only ("monthly" | "yearly");
 * cancel stops renewal but keeps access to the end of the paid period, and can be undone before that end;
 * freeze lasts at most 6 months and is NEVER access. NOT decided (so not assumed): whether billing pauses during a
 * freeze, and any price.
 * Separately sold items (users/{uid}/clubPurchases) are a different document and are never touched here.
 */
export const TRIAL_DAYS = 14;
export const FREEZE_MAX_MONTHS = 6;
export const PLANS = ["monthly", "yearly"] as const;
export type Plan = (typeof PLANS)[number];
export const SOURCES = ["payment", "manual_grant", "gift", "trial"] as const;
export type Source = (typeof SOURCES)[number];
/** Sources that count as paid coverage for an automatic return from a freeze. A manual grant never does. */
const COVERING: Source[] = ["payment", "gift"];

export type MembershipDoc = {
  status?: string; until?: string | null; plan?: Plan | null; source?: Source | null;
  trialEndsAt?: string | null; cancelRequestedAt?: string | null;
  freeze?: { startedAt?: string; endsAt?: string } | null; rev?: number; updatedAt?: string; by?: string;
};
export type AccessState = "none" | "trialing" | "active" | "cancel_pending" | "frozen" | "expired" | "revoked";
export type Access = { active: boolean; state: AccessState; reason: string; accessUntil: string | null };

const ms = (v: unknown): number => (typeof v === "string" ? Date.parse(v) : NaN);
export function addMonthsUtc(startMs: number, months: number): number { const d = new Date(startMs); d.setUTCMonth(d.getUTCMonth() + months); return d.getTime(); }
const A = (active: boolean, state: AccessState, reason: string, accessUntil: string | null = null): Access => ({ active, state, reason, accessUntil });

/** THE single decision: is this membership granting access right now? Pure; fails closed on anything unknown or malformed. */
export function membershipAccess(d: MembershipDoc | undefined | null, nowMs: number): Access {
  if (!d || typeof d !== "object") return A(false, "none", "no_membership");
  const cancel = !!d.cancelRequestedAt;
  const live = (s: AccessState): AccessState => (cancel && s !== "none" ? "cancel_pending" : s);
  switch (d.status) {
    case "revoked": return A(false, "revoked", "revoked");
    case "trialing": {
      const t = ms(d.trialEndsAt);
      if (!Number.isFinite(t)) return A(false, "none", "invalid_trial");
      return t > nowMs ? A(true, live("trialing"), "trial_running", d.trialEndsAt!) : A(false, "expired", "trial_ended", d.trialEndsAt!);
    }
    case "frozen": {
      const f = d.freeze, s = ms(f?.startedAt), e = ms(f?.endsAt);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || e > addMonthsUtc(s, FREEZE_MAX_MONTHS)) return A(false, "frozen", "invalid_freeze");
      if (nowMs < e) return A(false, "frozen", "frozen");
      const u = ms(d.until);
      const covered = Number.isFinite(u) && u > nowMs && !!d.source && COVERING.includes(d.source);
      return covered ? A(true, live("active"), "freeze_ended_covered", d.until!) : A(false, "expired", "freeze_ended_uncovered", d.until ?? null);
    }
    case "active": {
      if (!d.until) return A(true, live("active"), "no_end_date");
      const u = ms(d.until);
      if (!Number.isFinite(u)) return A(false, "none", "invalid_until");
      return u > nowMs ? A(true, live("active"), "paid_period", d.until) : A(false, "expired", "period_ended", d.until);
    }
    default: return A(false, "none", "unknown_status");
  }
}

export type Action =
  | { type: "startTrial"; plan?: Plan | null }
  | { type: "grant"; source: Exclude<Source, "trial">; plan?: Plan | null; until?: string | null }
  | { type: "revoke" }
  | { type: "requestCancel" } | { type: "undoCancel" }
  | { type: "freeze"; endsAt: string } | { type: "unfreeze" };
export type EventType = "trial_started" | "granted" | "revoked" | "cancel_requested" | "cancel_undone" | "frozen" | "unfrozen";
export type MembershipEvent = { rev: number; type: EventType; at: string; by: string; source: Source | null; plan: Plan | null; from: AccessState; to: AccessState; until: string | null };
export type Result = { ok: true; next: MembershipDoc; event: MembershipEvent } | { ok: false; code: string };

const fail = (code: string): Result => ({ ok: false, code });
export const validPlan = (p: unknown): p is Plan | null | undefined => p == null || (PLANS as readonly string[]).includes(p as string);

/** Pure transition. Never grants access by itself except through an explicit trial or grant. */
export function transition(cur: MembershipDoc | undefined, action: Action, nowMs: number, by: string): Result {
  const now = new Date(nowMs).toISOString();
  const before = membershipAccess(cur, nowMs);
  const rev = (cur?.rev ?? 0) + 1;
  const mk = (type: EventType, next: MembershipDoc): Result => {
    const doc: MembershipDoc = { ...(cur ?? {}), ...next, rev, updatedAt: now, by };
    const after = membershipAccess(doc, nowMs);
    return { ok: true, next: doc, event: { rev, type, at: now, by, source: doc.source ?? null, plan: doc.plan ?? null, from: before.state, to: after.state, until: doc.until ?? doc.trialEndsAt ?? null } };
  };
  switch (action.type) {
    case "startTrial": {
      if (cur) return fail("trial_unavailable");
      if (!validPlan(action.plan)) return fail("invalid_plan");
      return mk("trial_started", { status: "trialing", source: "trial", plan: action.plan ?? null, until: null, trialEndsAt: new Date(nowMs + TRIAL_DAYS * 86400000).toISOString(), cancelRequestedAt: null, freeze: null });
    }
    case "grant": {
      if (!validPlan(action.plan)) return fail("invalid_plan");
      if (!(SOURCES as readonly string[]).includes(action.source) || (action.source as string) === "trial") return fail("invalid_source");
      const u = action.until == null ? null : ms(action.until);
      if (action.until != null && !Number.isFinite(u as number)) return fail("invalid_until");
      if (action.source !== "manual_grant" && (u == null || (u as number) <= nowMs)) return fail("coverage_required");
      return mk("granted", { status: "active", source: action.source, plan: action.plan ?? null, until: action.until ?? null, trialEndsAt: null, cancelRequestedAt: null, freeze: null });
    }
    case "revoke": return mk("revoked", { status: "revoked", cancelRequestedAt: null, freeze: null });
    case "requestCancel": {
      if (!before.active) return fail("no_active_membership");
      if (cur?.cancelRequestedAt) return fail("already_cancel_requested");
      if (cur?.status === "active" && !cur.until) return fail("nothing_to_cancel");
      return mk("cancel_requested", { cancelRequestedAt: now });
    }
    case "undoCancel": {
      if (!cur?.cancelRequestedAt) return fail("no_cancel_request");
      if (!before.active) return fail("period_ended");
      return mk("cancel_undone", { cancelRequestedAt: null });
    }
    case "freeze": {
      if (cur?.status !== "active" || !before.active) return fail("cannot_freeze");
      const e = ms(action.endsAt);
      if (!Number.isFinite(e) || e <= nowMs) return fail("invalid_freeze");
      if (e > addMonthsUtc(nowMs, FREEZE_MAX_MONTHS)) return fail("freeze_too_long");
      return mk("frozen", { status: "frozen", freeze: { startedAt: now, endsAt: new Date(e).toISOString() } });
    }
    case "unfreeze": {
      if (cur?.status !== "frozen") return fail("not_frozen");
      return mk("unfrozen", { status: "active", freeze: null });
    }
  }
}

export const docRef = (db: FirebaseFirestore.Firestore, uid: string) => db.doc(`users/${uid}/clubMembership/main`);
export const eventRef = (db: FirebaseFirestore.Firestore, uid: string, rev: number) => db.doc(`users/${uid}/membershipEvents/e${String(rev).padStart(6, "0")}`);

/** Applies one transition and appends its event in the SAME transaction (reads first, then writes). */
export async function changeMembership(uid: string, action: Action, by: string, nowMs = Date.now()): Promise<Result> {
  getAdminApp();
  const db = admin.firestore();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef(db, uid));
    const cur = snap.exists ? (snap.data() as MembershipDoc) : undefined;
    const r = transition(cur, action, nowMs, by);
    if (!r.ok) return r;
    tx.set(docRef(db, uid), r.next as Record<string, unknown>);
    tx.set(eventRef(db, uid, r.event.rev), r.event as unknown as Record<string, unknown>);
    return r;
  });
}

export async function readMembership(uid: string, nowMs = Date.now()): Promise<{ doc: MembershipDoc | undefined; access: Access }> {
  getAdminApp();
  const s = await admin.firestore().doc(`users/${uid}/clubMembership/main`).get();
  const doc = s.exists ? (s.data() as MembershipDoc) : undefined;
  return { doc, access: membershipAccess(doc, nowMs) };
}

/** What a member may see about their own membership. No price, no billing details, no history. */
export function memberView(doc: MembershipDoc | undefined, a: Access) {
  return {
    state: a.state, active: a.active, plan: doc?.plan ?? null, source: doc?.source ?? (doc ? "manual_grant" : null),
    accessUntil: a.accessUntil, trialEndsAt: doc?.status === "trialing" ? doc.trialEndsAt ?? null : null,
    cancelRequested: !!doc?.cancelRequestedAt && a.active,
  };
}

// ---- Admin operational views (no profile data, no conversation text, no Wingpact data) ----
export const ADMIN_LIST_LIMIT = 1000;
export const ADMIN_EVENTS_LIMIT = 100;
export type AdminMembershipRow = {
  uid: string; state: AccessState; active: boolean; status: string | null; source: Source | null; legacy: boolean; plan: Plan | null;
  accessUntil: string | null; trialEndsAt: string | null; cancelRequested: boolean; rev: number; updatedAt: string | null; by: string | null;
};
export function adminRow(uid: string, d: MembershipDoc | undefined, nowMs: number): AdminMembershipRow {
  const a = membershipAccess(d, nowMs);
  return {
    uid, state: a.state, active: a.active, status: typeof d?.status === "string" ? d.status : null,
    source: d?.source ?? null, legacy: !!d && !d.source, plan: d?.plan === "monthly" || d?.plan === "yearly" ? d.plan : null,
    accessUntil: a.accessUntil, trialEndsAt: d?.status === "trialing" ? d.trialEndsAt ?? null : null,
    cancelRequested: !!d?.cancelRequestedAt && a.active, rev: typeof d?.rev === "number" ? d.rev : 0,
    updatedAt: d?.updatedAt ?? null, by: d?.by ?? null,
  };
}
/** Every membership document (collection group "clubMembership", no filter so no index), newest change first; bounded. */
export async function listMemberships(nowMs = Date.now()): Promise<{ items: AdminMembershipRow[]; truncated: boolean }> {
  getAdminApp();
  const snap = await admin.firestore().collectionGroup("clubMembership").limit(ADMIN_LIST_LIMIT + 1).get();
  const items: AdminMembershipRow[] = [];
  for (const d of snap.docs.slice(0, ADMIN_LIST_LIMIT)) {
    const m = /^users\/([^/]+)\/clubMembership\/main$/.exec(d.ref.path);
    if (m) items.push(adminRow(m[1], d.data() as MembershipDoc, nowMs));
  }
  items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { items, truncated: snap.docs.length > ADMIN_LIST_LIMIT };
}
export async function memberEvents(uid: string): Promise<{ events: MembershipEvent[]; truncated: boolean }> {
  getAdminApp();
  const snap = await admin.firestore().collection(`users/${uid}/membershipEvents`).orderBy("rev", "desc").limit(ADMIN_EVENTS_LIMIT + 1).get();
  const rows = snap.docs.slice(0, ADMIN_EVENTS_LIMIT).map((d) => {
    const e = d.data() as MembershipEvent;
    return { rev: e.rev, type: e.type, at: e.at, by: e.by, source: e.source ?? null, plan: e.plan ?? null, from: e.from, to: e.to, until: e.until ?? null };
  });
  return { events: rows, truncated: snap.docs.length > ADMIN_EVENTS_LIMIT };
}

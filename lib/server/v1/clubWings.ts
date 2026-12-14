import { admin, getAdminApp } from "@/lib/firebase/admin";

/**
 * Derech Keva wing library (PR 1): wings a member can browse and pick, with live member counts.
 * Server-only collections (no Firestore client rule matches them, so no rules/indexes deploy):
 *   clubWings/{id}       the wing (admin-managed). `seats` is a small map uid -> {status, expiresAt}; it is the single
 *                        source of truth for the count, is never returned to anyone, and is capped by `capacity`.
 *   clubWingSeats/{uid}  one pointer per member (one wing at a time) with the verified e-mail used later to match
 *                        the member inside the Wingpact app. Removed with the account.
 * A reserved seat expires after RESERVATION_DAYS and is then ignored by the count, so no cron is needed.
 * Members never see who is in a wing, only a number. Admins see counts only.
 */
export const WING_STATUSES = ["טיוטה", "פתוחה", "סגורה", "ארכיון"] as const;
export const WING_REGIONS = ["צפון", "חיפה והקריות", "שרון", "מרכז ותל אביב", "ירושלים", "דרום", "ארצי"] as const;
export const GENDER_POLICIES = ["נשים", "גברים", "מעורב"] as const;
export const WLIMITS = { name: 80, description: 1000, minAge: 18, maxAge: 120, minCapacity: 2, maxCapacity: 100, defaultCapacity: 25 };
export const RESERVATION_DAYS = 7;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type Seat = { status: "שמור" | "מחובר"; expiresAt: string | null };
export type WingFields = { name: string; description: string; region: (typeof WING_REGIONS)[number]; genderPolicy: (typeof GENDER_POLICIES)[number]; ageMin: number | null; ageMax: number | null; capacity: number; appWingId: string | null };

const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
const optAge = (v: unknown): number | null | undefined => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= WLIMITS.minAge && n <= WLIMITS.maxAge ? n : undefined;
};

export function parseWing(raw: any): { ok: true; v: WingFields } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "body" };
  const name = typeof raw.name === "string" && raw.name.length <= WLIMITS.name ? raw.name.trim() : ""; if (!name) return { ok: false, reason: "name" };
  const description = raw.description === undefined ? "" : typeof raw.description === "string" && raw.description.length <= WLIMITS.description ? raw.description.trim() : null;
  if (description === null) return { ok: false, reason: "description" };
  const region = oneOf(raw.region, WING_REGIONS); if (!region) return { ok: false, reason: "region" };
  const genderPolicy = oneOf(raw.genderPolicy ?? "מעורב", GENDER_POLICIES); if (!genderPolicy) return { ok: false, reason: "genderPolicy" };
  const ageMin = optAge(raw.ageMin); if (ageMin === undefined) return { ok: false, reason: "ageMin" };
  const ageMax = optAge(raw.ageMax); if (ageMax === undefined) return { ok: false, reason: "ageMax" };
  if (ageMin !== null && ageMax !== null && ageMin > ageMax) return { ok: false, reason: "ageMin above ageMax" };
  const capacity = raw.capacity === undefined || raw.capacity === "" || raw.capacity === null ? WLIMITS.defaultCapacity : Number(raw.capacity);
  if (!Number.isInteger(capacity) || capacity < WLIMITS.minCapacity || capacity > WLIMITS.maxCapacity) return { ok: false, reason: "capacity" };
  const appWingId = raw.appWingId === undefined || raw.appWingId === null || raw.appWingId === "" ? null : typeof raw.appWingId === "string" && ID.test(raw.appWingId) ? raw.appWingId : undefined;
  if (appWingId === undefined) return { ok: false, reason: "appWingId" };
  return { ok: true, v: { name, description, region, genderPolicy, ageMin, ageMax, capacity, appWingId } };
}
export const wingPublishProblem = (w: WingFields): string | null => (w.appWingId ? null : "appWingId required to publish");

export const wingRef = (id: string) => { getAdminApp(); return admin.firestore().doc(`clubWings/${id}`); };
export const seatRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`clubWingSeats/${uid}`); };
export const validWingId = (id: string) => ID.test(id);

/** Seats that still count: connected members and reservations that have not expired. */
export const liveSeats = (seats: Record<string, Seat> | undefined, nowIso: string): Record<string, Seat> => {
  const out: Record<string, Seat> = {};
  for (const [uid, s] of Object.entries(seats ?? {})) if (s.status === "מחובר" || (s.expiresAt && s.expiresAt > nowIso)) out[uid] = s;
  return out;
};
export const countsOf = (w: any, nowIso: string) => {
  const live = Object.values(liveSeats(w.seats, nowIso));
  const joined = live.filter((s) => s.status === "מחובר").length;
  return { joinedCount: joined, reservedCount: live.length - joined, memberCount: live.length };
};

export const appUrl = () => process.env.CLUB_WING_APP_URL || null;

export function wingMemberView(id: string, w: any, nowIso: string, mine: { status: string; expiresAt: string | null } | null) {
  const { memberCount } = countsOf(w, nowIso);
  return {
    id, name: w.name, description: w.description, region: w.region, genderPolicy: w.genderPolicy, ageMin: w.ageMin ?? null, ageMax: w.ageMax ?? null,
    capacity: w.capacity, memberCount, full: memberCount >= w.capacity, open: w.status === "פתוחה",
    mine: mine ? { status: mine.status, expiresAt: mine.expiresAt } : null,
  };
}
export function adminWingView(id: string, w: any, nowIso: string) {
  const { seats: _seats, ...rest } = w;
  return { id, ...rest, ...countsOf(w, nowIso) };
}

/** A wing fits the member's filters. Unset filters match everything; "ארצי" and "מעורב" wings always fit a region / gender filter. */
export function matchesFilters(w: any, f: { region?: string | null; gender?: string | null; age?: number | null }): boolean {
  if (f.region && w.region !== f.region && w.region !== "ארצי") return false;
  if (f.gender && w.genderPolicy !== f.gender && w.genderPolicy !== "מעורב") return false;
  if (f.age != null) {
    if (w.ageMin != null && f.age < w.ageMin) return false;
    if (w.ageMax != null && f.age > w.ageMax) return false;
  }
  return true;
}

export async function verifiedEmailOf(uid: string): Promise<string | null> {
  getAdminApp();
  const u = await admin.auth().getUser(uid).catch(() => null);
  return u && u.emailVerified && u.email ? u.email.trim().toLowerCase() : null;
}

/** Removes the member's seat (used by account deletion). Safe when there is none. */
export async function releaseSeat(uid: string): Promise<void> {
  getAdminApp();
  const db = admin.firestore();
  const s = await seatRef(uid).get();
  if (!s.exists) return;
  const wid = (s.data() as any).wingId;
  await db.runTransaction(async (tx) => {
    const w = wid && validWingId(wid) ? await tx.get(wingRef(wid)) : null;
    if (w?.exists) { const d = w.data() as any; const seats = { ...(d.seats ?? {}) }; delete seats[uid]; tx.set(wingRef(wid), { ...d, seats }); }
    tx.delete(seatRef(uid));
  });
}

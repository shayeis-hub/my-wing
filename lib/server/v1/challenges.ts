import { admin, getAdminApp } from "@/lib/firebase/admin";
import { ACCESS, canAccess, validId } from "@/lib/server/v1/content";
import { jerusalemDate } from "@/lib/server/v1/sessions";

/**
 * Derech Keva community challenges (MVP), server side. Independent of Wingpact tracking data:
 * nothing here reads weight, mood, notes or any other personal tracking record.
 *
 * Collections (server-only, no Firestore client rule matches them, so no rules/indexes deploy):
 *   clubChallenges/{id}                         the challenge (admin-managed). Holds only an aggregate joinedCount.
 *   users/{uid}/challengeParticipation/{id}     PRIVATE per-member state: joinedAt + checkins[] (YYYY-MM-DD).
 *                                               Purged with the account (recursiveDelete); counter fixed in accountCleanup.
 * Consent and privacy: joining is an explicit act; progress is returned only to its owner. No endpoint returns
 * another member's participation, there is no leaderboard, and admins see only the aggregate joinedCount.
 * Days are Asia/Jerusalem calendar days decided by the server ("today"), never by the client.
 * Entitlement is the same canAccess() as content/sessions (purchase grants keyed by the challenge id).
 */

export const CHALLENGE_STATUSES = ["טיוטה", "פורסם", "סגור", "ארכיון"] as const;
export const CLIMITS = { title: 120, description: 2000, action: 160, maxDays: 366 };
export const MAX_BACKFILL_DAYS = 1; // today and yesterday can be marked

export type ChallengeFields = {
  title: string; description: string; startDate: string; endDate: string; dailyAction: string;
  targetDays: number; access: (typeof ACCESS)[number]; price: number;
};

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function dayNumber(date: string): number | null {
  const m = DATE.exec(date); if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? Math.round(ms / 86400000) : null;
}
export const addDays = (date: string, n: number): string => new Date((dayNumber(date)! + n) * 86400000).toISOString().slice(0, 10);
export const durationDays = (c: { startDate: string; endDate: string }) => (dayNumber(c.endDate)! - dayNumber(c.startDate)!) + 1;

export function parseChallenge(raw: any): { ok: true; v: ChallengeFields } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "body" };
  const title = str(raw.title, CLIMITS.title)?.trim(); if (!title) return { ok: false, reason: "title" };
  const description = str(raw.description ?? "", CLIMITS.description); if (description === null) return { ok: false, reason: "description" };
  const dailyAction = str(raw.dailyAction ?? "", CLIMITS.action)?.trim(); if (!dailyAction) return { ok: false, reason: "dailyAction" };
  const s = typeof raw.startDate === "string" ? dayNumber(raw.startDate) : null, e = typeof raw.endDate === "string" ? dayNumber(raw.endDate) : null;
  if (s === null) return { ok: false, reason: "startDate" };
  if (e === null) return { ok: false, reason: "endDate" };
  const span = e - s + 1;
  if (span < 1) return { ok: false, reason: "endDate before startDate" };
  if (span > CLIMITS.maxDays) return { ok: false, reason: "challenge longer than 366 days" };
  const target = raw.targetDays === undefined || raw.targetDays === "" || raw.targetDays === null ? span : Number(raw.targetDays);
  if (!Number.isInteger(target) || target < 1 || target > span) return { ok: false, reason: "targetDays" };
  const access = oneOf(raw.access ?? "חברים", ACCESS); if (!access) return { ok: false, reason: "access" };
  const price = raw.price === undefined || raw.price === "" ? 0 : Number(raw.price);
  if (!Number.isFinite(price) || price < 0 || price > 100000) return { ok: false, reason: "price" };
  if (access === "רכישה נפרדת" && !(price > 0)) return { ok: false, reason: "price required for paid access" };
  return { ok: true, v: { title, description: description.trim(), startDate: raw.startDate, endDate: raw.endDate, dailyAction, targetDays: target, access, price } };
}
export function challengePublishProblem(c: ChallengeFields): string | null {
  return c.description.trim() ? null : "description required to publish";
}

export const challengeRef = (id: string) => { getAdminApp(); return admin.firestore().doc(`clubChallenges/${id}`); };
export const participationRef = (uid: string, id: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/challengeParticipation/${id}`); };
export { validId };

export type Participation = { joinedAt: string; checkins: string[] };
export const checkinsOf = (p: any): string[] => (p && Array.isArray(p.checkins) ? p.checkins : []);

export const phaseOfChallenge = (c: { startDate: string; endDate: string }, today: string): "upcoming" | "running" | "ended" =>
  today < c.startDate ? "upcoming" : today <= c.endDate ? "running" : "ended";

/** Check-in dates that count: inside the challenge window and not in the future. */
export const countedDays = (c: { startDate: string; endDate: string }, checkins: string[], today: string) =>
  [...new Set(checkins)].filter((d) => d >= c.startDate && d <= c.endDate && d <= today).sort();

/** Current streak: consecutive counted days ending today, or ending yesterday if today is not marked yet. */
export function streakOf(days: string[], today: string): number {
  const set = new Set(days);
  let cur = set.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (set.has(cur)) { n++; cur = addDays(cur, -1); }
  return n;
}

/** The member's own view. Contains the caller's progress only. */
export async function memberChallengeView(uid: string, adminFlag: boolean, id: string, c: any, p: any | null, today: string, nowMs: number) {
  const entitled = await canAccess(uid, adminFlag, { id, access: c.access }, nowMs);
  const phase = phaseOfChallenge(c, today);
  const open = c.status === "פורסם" && phase !== "ended";
  const joined = !!p;
  const days = joined ? countedDays(c, checkinsOf(p), today) : [];
  const total = durationDays(c);
  const elapsed = phase === "upcoming" ? 0 : Math.min(total, dayNumber(today)! - dayNumber(c.startDate)! + 1);
  return {
    id, title: c.title, description: c.description, startDate: c.startDate, endDate: c.endDate, dailyAction: c.dailyAction,
    targetDays: c.targetDays, totalDays: total, access: c.access, price: c.price, status: c.status, phase, open, entitled, today,
    joined, canJoin: entitled && open && !joined,
    canCheckin: joined && entitled && open && phase === "running",
    progress: joined ? { joinedAt: p.joinedAt, doneDays: days.length, todayDone: days.includes(today), streak: streakOf(days, today), completed: days.length >= c.targetDays, daysElapsed: elapsed, daysLeft: phase === "ended" ? 0 : Math.max(0, dayNumber(c.endDate)! - Math.max(dayNumber(today)!, dayNumber(c.startDate)! - 1)), checkins: days } : null,
  };
}

export function adminChallengeView(id: string, c: any, today = jerusalemDate(Date.now())) {
  return { id, ...c, joinedCount: c.joinedCount ?? 0, phase: phaseOfChallenge(c, today) };
}

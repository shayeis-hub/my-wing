import { admin, getAdminApp } from "@/lib/firebase/admin";
import { ACCESS, canAccess, publishedRef, validId } from "@/lib/server/v1/content";

/**
 * Derech Keva sessions (community meetings + activity board), server side.
 *
 * Collections (server-only: no Firestore client rule matches them, so no rules deploy is needed):
 *   clubSessions/{id}   one document per session: fields, status, revision, attendeeIds[] (registrations), recordingContentId.
 *
 * Registration lives INSIDE the session document (attendeeIds + a transaction), so capacity and "no double
 * registration" are enforced atomically. Members never receive attendeeIds. Account deletion removes the uid
 * from attendeeIds (lib/server/accountCleanup.ts).
 *
 * Time: the admin enters date + time as Asia/Jerusalem wall-clock; `startsAt` (UTC ISO) is computed here.
 * Authorization: identical to content (canAccess): "חינם" any signed-in user, "חברים" active membership grant,
 * "רכישה נפרדת" purchase grant keyed by the session id (temporary stand-ins until billing/entitlements are active).
 * Recording: a normal content item (kind "הקלטה") in the existing library; the session only points at it.
 * Reminders (future): reminderOffsetsMin is stored on the session; nothing is sent by this module.
 */

export const TZ = "Asia/Jerusalem";
export const ACTIVITY_TYPES = ["מפגש קהילתי", "הרצאת אורח", "סדנה", "שאלות ותשובות", "מפגש אימון"] as const;
export const HOST_KINDS = ["מנחה", "מומחה אורח"] as const;
export const SESSION_STATUSES = ["טיוטה", "פורסם", "בוטל"] as const;
export const SLIMITS = { title: 120, description: 2000, host: 80, url: 1000, maxCapacity: 2000, minDuration: 5, maxDuration: 480 };
export const DEFAULT_REMINDER_OFFSETS_MIN = [1440, 60];

export type SessionFields = {
  title: string; activity: (typeof ACTIVITY_TYPES)[number]; description: string; date: string; time: string;
  durationMin: number; hostKind: (typeof HOST_KINDS)[number]; hostName: string; joinUrl: string;
  capacity: number | null; access: (typeof ACCESS)[number]; price: number;
};

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
const HTTPS_URL = /^https:\/\/[^\s<>"']{1,1000}$/i;

const dtf = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
function partsIn(ms: number) {
  const p = Object.fromEntries(dtf.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, asUtc: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}
/** Asia/Jerusalem wall-clock -> epoch ms. null when the date/time is invalid or does not exist (DST gap). */
export function jerusalemToMs(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t) return null;
  const [y, mo, da, h, mi] = [+d[1], +d[2], +d[3], +t[1], +t[2]];
  const guess = Date.UTC(y, mo - 1, da, h, mi);
  if (new Date(guess).getUTCDate() !== da) return null;
  let ms = guess;
  for (let i = 0; i < 3; i++) ms = guess - (partsIn(ms).asUtc - ms);
  const back = partsIn(ms);
  return back.date === date && back.time === time ? ms : null;
}

export function parseSession(raw: any): { ok: true; v: SessionFields } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "body" };
  const title = str(raw.title, SLIMITS.title)?.trim(); if (!title) return { ok: false, reason: "title" };
  const activity = oneOf(raw.activity ?? "מפגש קהילתי", ACTIVITY_TYPES); if (!activity) return { ok: false, reason: "activity" };
  const description = str(raw.description ?? "", SLIMITS.description); if (description === null) return { ok: false, reason: "description" };
  const date = typeof raw.date === "string" ? raw.date : "", time = typeof raw.time === "string" ? raw.time : "";
  if (jerusalemToMs(date, time) === null) return { ok: false, reason: "date/time" };
  const dur = raw.durationMin === undefined || raw.durationMin === "" ? 60 : Number(raw.durationMin);
  if (!Number.isInteger(dur) || dur < SLIMITS.minDuration || dur > SLIMITS.maxDuration) return { ok: false, reason: "durationMin" };
  const hostKind = oneOf(raw.hostKind ?? "מנחה", HOST_KINDS); if (!hostKind) return { ok: false, reason: "hostKind" };
  const hostName = str(raw.hostName ?? "", SLIMITS.host); if (hostName === null) return { ok: false, reason: "hostName" };
  const joinUrl = typeof (raw.joinUrl ?? "") === "string" ? String(raw.joinUrl ?? "").trim() : null;
  if (joinUrl === null || (joinUrl !== "" && !HTTPS_URL.test(joinUrl))) return { ok: false, reason: "joinUrl (https only)" };
  let capacity: number | null = null;
  if (raw.capacity !== undefined && raw.capacity !== null && raw.capacity !== "") {
    capacity = Number(raw.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > SLIMITS.maxCapacity) return { ok: false, reason: "capacity" };
  }
  const access = oneOf(raw.access ?? "חברים", ACCESS); if (!access) return { ok: false, reason: "access" };
  const price = raw.price === undefined || raw.price === "" ? 0 : Number(raw.price);
  if (!Number.isFinite(price) || price < 0 || price > 100000) return { ok: false, reason: "price" };
  if (access === "רכישה נפרדת" && !(price > 0)) return { ok: false, reason: "price required for paid access" };
  return { ok: true, v: { title, activity, description: description.trim(), date, time, durationMin: dur, hostKind, hostName: hostName.trim(), joinUrl, capacity, access, price } };
}

export function sessionPublishProblem(s: SessionFields): string | null {
  if (!s.description.trim()) return "description required to publish";
  if (!s.hostName.trim()) return "host name required to publish";
  return null;
}

export const sessionRef = (id: string) => { getAdminApp(); return admin.firestore().doc(`clubSessions/${id}`); };
export { validId };

export const startsAtMs = (s: { date: string; time: string }) => jerusalemToMs(s.date, s.time) ?? Number.MAX_SAFE_INTEGER;
export function phaseOf(s: { date: string; time: string; durationMin: number }, nowMs: number): "upcoming" | "live" | "ended" {
  const start = startsAtMs(s);
  return nowMs < start ? "upcoming" : nowMs < start + s.durationMin * 60000 ? "live" : "ended";
}

export const attendeesOf = (s: any): string[] => (Array.isArray(s.attendeeIds) ? s.attendeeIds : []);
export const HARD_ATTENDEE_LIMIT = SLIMITS.maxCapacity;

/** The member-facing view. Join link only for an entitled, registered caller; recording only when the library item is readable. */
export async function memberView(uid: string, adminFlag: boolean, id: string, s: any, nowMs: number) {
  const ids = attendeesOf(s);
  const registered = ids.includes(uid);
  const entitled = await canAccess(uid, adminFlag, { id, access: s.access }, nowMs);
  const phase = phaseOf(s, nowMs);
  const cap: number | null = s.capacity ?? null;
  const count = ids.length;
  let recording: { contentId: string; title: string } | null = null;
  if (s.recordingContentId) {
    getAdminApp();
    const ps = await publishedRef(s.recordingContentId).get();
    if (ps.exists) {
      const p = ps.data() as any;
      if (await canAccess(uid, adminFlag, { id: s.recordingContentId, access: p.access }, nowMs)) recording = { contentId: s.recordingContentId, title: p.title };
    }
  }
  return {
    id, title: s.title, activity: s.activity, description: s.description, date: s.date, time: s.time, tz: TZ,
    startsAt: new Date(startsAtMs(s)).toISOString(), durationMin: s.durationMin, hostKind: s.hostKind, hostName: s.hostName,
    access: s.access, price: s.price, status: s.status, phase, capacity: cap, spotsLeft: cap === null ? null : Math.max(0, cap - count),
    full: cap !== null && count >= cap, entitled, registered,
    joinUrl: entitled && registered && s.status === "פורסם" && phase !== "ended" ? s.joinUrl || "" : "",
    recording,
  };
}

/** Admin-facing view: everything except the raw attendee ids, plus derived fields. */
export function adminView(id: string, s: any, nowMs = Date.now()) {
  const { attendeeIds, ...rest } = s;
  return { id, ...rest, registeredCount: attendeesOf({ attendeeIds }).length, phase: phaseOf(s, nowMs), startsAt: new Date(startsAtMs(s)).toISOString() };
}

/** Today's calendar date (YYYY-MM-DD) in Asia/Jerusalem. */
export const jerusalemDate = (ms: number) => partsIn(ms).date;

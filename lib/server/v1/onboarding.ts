import { admin, getAdminApp } from "@/lib/firebase/admin";
import { canAccess } from "@/lib/server/v1/content";
import { jerusalemDate, phaseOf, startsAtMs } from "@/lib/server/v1/sessions";
import { phaseOfChallenge } from "@/lib/server/v1/challenges";

/**
 * Derech Keva member onboarding journey (server side). It extends the existing sign-in / membership / profile flow;
 * it is NOT a second registration path: identity comes from the token, access from the membership grant.
 *
 * Data (server-only collections, no Firestore client rule, so no rules/indexes deploy):
 *   users/{uid}/clubProfile/main   PRIVATE profile values + step flags. Only the owner can read them (GET /me/onboarding).
 *   clubOnboarding/{uid}           admin-visible STATUS only: display name, step flags, counts, timestamps. Never profile values.
 * Never read here: weight, mood, notes or any Wingpact tracking data. No notifications, no automation.
 * A member is never blocked by an incomplete profile: every field is optional and the journey can be finished any time.
 */

export const STEPS = [
  { id: "basics", label: "פרטים אישיים" },
  { id: "goals", label: "מטרות אישיות" },
  { id: "routine", label: "הרגלים ושגרה" },
  { id: "support", label: "העדפות ליווי" },
  { id: "region", label: "התאמת כנף" },
  { id: "sharing", label: "שיתוף ופרטיות" },
] as const;
export type StepId = (typeof STEPS)[number]["id"];
export const GENDERS = ["", "אישה", "גבר", "אחר", "מעדיפ/ה לא לציין"] as const;
export const OLIMITS = { text: 300, region: 80, minAge: 18, maxAge: 120 };

type Values = { age: number | null; gender: string; goal: string; routine: string; support: string; region: string; groupPreference: string };
export const EMPTY_VALUES: Values = { age: null, gender: "", goal: "", routine: "", support: "", region: "", groupPreference: "" };
export type ProfileDoc = { values: Values; parts: boolean[]; startedAt: string | null; completedAt: string | null; revision: number; updatedAt?: string };
export const emptyDoc = (): ProfileDoc => ({ values: { ...EMPTY_VALUES }, parts: STEPS.map(() => false), startedAt: null, completedAt: null, revision: 0 });

const FIELDS: Record<StepId, (keyof Values)[]> = { basics: ["age", "gender"], goals: ["goal"], routine: ["routine"], support: ["support"], region: ["region", "groupPreference"], sharing: [] };

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v.trim() : null);

/** Validates only the fields that belong to the step. Unknown fields are rejected. */
export function parseStepValues(step: StepId, raw: unknown): { ok: true; v: Partial<Values> } | { ok: false; reason: string } {
  const o = raw === undefined ? {} : raw;
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: false, reason: "values" };
  const allowed = FIELDS[step];
  for (const k of Object.keys(o)) if (!allowed.includes(k as keyof Values)) return { ok: false, reason: `unknown field ${k}` };
  const v: Partial<Values> = {};
  const r = o as Record<string, unknown>;
  if ("age" in r) {
    if (r.age === null || r.age === "") v.age = null;
    else { const n = Number(r.age); if (!Number.isInteger(n) || n < OLIMITS.minAge || n > OLIMITS.maxAge) return { ok: false, reason: "age" }; v.age = n; }
  }
  if ("gender" in r) { if (typeof r.gender !== "string" || !(GENDERS as readonly string[]).includes(r.gender)) return { ok: false, reason: "gender" }; v.gender = r.gender; }
  for (const k of ["goal", "routine", "support", "groupPreference"] as const) if (k in r) { const t = text(r[k], OLIMITS.text); if (t === null) return { ok: false, reason: k }; v[k] = t; }
  if ("region" in r) { const t = text(r.region, OLIMITS.region); if (t === null) return { ok: false, reason: "region" }; v.region = t; }
  return { ok: true, v };
}

export const profileRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/clubProfile/main`); };
export const statusRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`clubOnboarding/${uid}`); };
export const statusOf = (d: { parts: boolean[]; completedAt: string | null; startedAt: string | null }) =>
  d.completedAt ? "completed" : d.startedAt ? "in_progress" : "not_started";
export const doneCount = (parts: boolean[]) => parts.filter(Boolean).length;

/** The member's own view. Contains the caller's own profile values only. */
export function ownView(d: ProfileDoc) {
  return {
    status: statusOf(d), startedAt: d.startedAt, completedAt: d.completedAt, doneCount: doneCount(d.parts), total: STEPS.length,
    steps: STEPS.map((s, i) => ({ id: s.id, label: s.label, done: !!d.parts[i] })),
    nextStep: STEPS.find((_, i) => !d.parts[i])?.id ?? null,
    profile: d.values, revision: d.revision,
  };
}

/** What the admin sees: status and counts, never profile values. */
export function adminRow(uid: string, s: any) {
  return { uid, displayName: s.displayName ?? null, status: statusOf(s), doneCount: doneCount(s.parts ?? []), total: STEPS.length, steps: STEPS.map((x, i) => ({ id: x.id, done: !!(s.parts ?? [])[i] })), startedAt: s.startedAt ?? null, completedAt: s.completedAt ?? null, updatedAt: s.updatedAt ?? null };
}

const TOPIC_WORDS: [RegExp, string][] = [
  [/שינה|לישון|עייפ/, "שינה"], [/תזונה|אוכל|מים|משקל|ארוחות|דיאט/, "תזונה"], [/ריצה|לרוץ|הליכה|תנועה|כושר|ספורט|צעדים/, "תנועה"], [/הרגל|התמד|שגרה|סדר|דחיינ/, "הרגלים"],
];
export const topicFor = (goal: string): string | null => TOPIC_WORDS.find(([re]) => re.test(goal))?.[1] ?? null;
const KIND_ORDER = ["מדריך", "מאמר", "מתכון", "קורס", "הקלטה"];

export type Suggestion = { kind: "content" | "session" | "challenge"; id: string; title: string; reason: string; screen: "content" | "events" | "challenges" };

/** A practical first step plus up to two more: best-matching content, the next session, an open challenge. All entitlement-checked. */
export async function suggestionsFor(uid: string, adminFlag: boolean, goal: string, nowMs = Date.now()): Promise<Suggestion[]> {
  getAdminApp();
  const db = admin.firestore();
  const out: Suggestion[] = [];
  const topic = topicFor(goal);
  const cs = await db.collection("contentPublished").limit(200).get();
  const items = cs.docs.map((d) => ({ id: d.id, c: d.data() as any })).sort((a, b) => {
    const t = (x: any) => (topic && x.c.topic === topic ? 0 : 1);
    const k = (x: any) => { const i = KIND_ORDER.indexOf(x.c.kind); return i < 0 ? 9 : i; };
    return t(a) - t(b) || k(a) - k(b) || String(a.c.title).localeCompare(String(b.c.title));
  });
  for (const it of items.slice(0, 25)) {
    if (await canAccess(uid, adminFlag, { id: it.id, access: it.c.access }, nowMs)) {
      out.push({ kind: "content", id: it.id, title: it.c.title, screen: "content", reason: topic && it.c.topic === topic ? `מתאים למטרה שלך (${topic})` : "נקודת פתיחה נוחה בספרייה" });
      break;
    }
  }
  const ss = await db.collection("clubSessions").where("status", "in", ["פורסם"]).limit(200).get();
  const sess = ss.docs.map((d) => ({ id: d.id, s: d.data() as any })).filter(({ s }) => phaseOf(s, nowMs) !== "ended").sort((a, b) => startsAtMs(a.s) - startsAtMs(b.s));
  for (const x of sess.slice(0, 10)) {
    if (await canAccess(uid, adminFlag, { id: x.id, access: x.s.access }, nowMs)) { out.push({ kind: "session", id: x.id, title: x.s.title, screen: "events", reason: "המפגש הקרוב במועדון" }); break; }
  }
  const today = jerusalemDate(nowMs);
  const chs = await db.collection("clubChallenges").where("status", "in", ["פורסם"]).limit(100).get();
  const open = chs.docs.map((d) => ({ id: d.id, c: d.data() as any })).filter(({ c }) => phaseOfChallenge(c, today) !== "ended").sort((a, b) => String(a.c.startDate).localeCompare(String(b.c.startDate)));
  for (const x of open.slice(0, 10)) {
    if (await canAccess(uid, adminFlag, { id: x.id, access: x.c.access }, nowMs)) { out.push({ kind: "challenge", id: x.id, title: x.c.title, screen: "challenges", reason: x.c.dailyAction }); break; }
  }
  return out;
}

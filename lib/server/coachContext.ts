import { admin, getAdminApp } from "@/lib/firebase/admin";
import { shiftDate } from "@/lib/coach/status";

export const CONTEXT_WINDOW_DAYS = 14;
const MEALS_LIMIT = 200;
const TOP_WORKOUT_TYPES = 5;
const MOOD_TREND_STEP = 0.5;
const STEPS_TREND_RATIO = 0.15;
const TYPE_LABEL = /^[\p{L}\p{N} _-]{1,40}$/u;
const INTENSITIES = ["light", "moderate", "intense"] as const;

export type Trend = "up" | "down" | "flat" | null;
export type CoachContext = {
  windowDays: number;
  from: string;
  to: string;
  loggedDays: number;
  meals: { loggedDays: number; count: number; avgCaloriesPerLoggedDay: number; avgProteinPerLoggedDay: number; byType: Record<string, number> } | null;
  mood: { entries: number; average: number; trend: Trend } | null;
  steps: { loggedDays: number; averagePerLoggedDay: number; trend: Trend } | null;
  workouts: { count: number; totalMinutes: number; perWeek: number; byType: { type: string; count: number; minutes: number }[]; byIntensity: Record<(typeof INTENSITIES)[number], number>; caloriesBurned: number | null } | null;
};
export type CoachContextResult = { consent: false; reason: "no_consent" | "no_club_wing" } | { consent: true; context: CoachContext };

export type DayInputs = {
  checkins: Map<string, Record<string, unknown>>;
  meals: { date: string; mealType: string; calories: number; protein: number }[];
  stepsByDate: Map<string, number>;
};

const israelDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const round = (n: number, step: number) => Math.round(n / step) * step;

function trendOf(older: number[], recent: number[], isFlat: (a: number, b: number) => boolean | "up" | "down"): Trend {
  if (older.length < 2 || recent.length < 2) return null;
  const r = isFlat(mean(older), mean(recent));
  return r === "up" || r === "down" ? r : "flat";
}

/** Compact, number-only summary of the last days: no free text, no weight, no photos. `dates` is newest first. */
export function summarize(dates: string[], input: DayInputs): CoachContext {
  const half = Math.floor(dates.length / 2);
  const recentDates = new Set(dates.slice(0, half));
  const olderDates = new Set(dates.slice(half));

  const mealDays = new Map<string, { cal: number; prot: number }>();
  const byType: Record<string, number> = {};
  for (const m of input.meals) {
    const d = mealDays.get(m.date) ?? { cal: 0, prot: 0 };
    d.cal += m.calories; d.prot += m.protein;
    mealDays.set(m.date, d);
    byType[m.mealType] = (byType[m.mealType] ?? 0) + 1;
  }
  const mealTotals = [...mealDays.values()];

  const moods = dates.flatMap((d) => { const v = input.checkins.get(d)?.mood; return finite(v) ? [{ d, v }] : []; });
  const steps = dates.flatMap((d) => { const v = input.stepsByDate.get(d); return finite(v) && v > 0 ? [{ d, v }] : []; });
  const pick = (xs: { d: string; v: number }[], set: Set<string>) => xs.filter((x) => set.has(x.d)).map((x) => x.v);

  const workouts: Record<string, unknown>[] = [];
  const workoutDays = new Set<string>();
  for (const d of dates) {
    const c = input.checkins.get(d);
    const list = Array.isArray(c?.workouts) && c.workouts.length ? c.workouts : (c?.workout as { done?: boolean } | undefined)?.done ? [c?.workout] : [];
    for (const w of list as Record<string, unknown>[]) if (w && (w.done === undefined || w.done === true)) { workouts.push(w); workoutDays.add(d); }
  }
  const types = new Map<string, { count: number; minutes: number }>();
  const byIntensity = { light: 0, moderate: 0, intense: 0 };
  let minutes = 0;
  let burned = 0;
  let burnedSeen = false;
  for (const w of workouts) {
    const label = typeof w.type === "string" && TYPE_LABEL.test(w.type.trim()) ? w.type.trim() : "other";
    const mins = finite(w.durationMinutes) && w.durationMinutes > 0 ? w.durationMinutes : 0;
    const t = types.get(label) ?? { count: 0, minutes: 0 };
    t.count += 1; t.minutes += mins; types.set(label, t);
    minutes += mins;
    if (typeof w.intensity === "string" && (INTENSITIES as readonly string[]).includes(w.intensity)) byIntensity[w.intensity as keyof typeof byIntensity] += 1;
    if (finite(w.caloriesBurned) && w.caloriesBurned > 0) { burned += w.caloriesBurned; burnedSeen = true; }
  }

  const logged = new Set<string>([...mealDays.keys(), ...moods.map((x) => x.d), ...steps.map((x) => x.d), ...workoutDays]);
  for (const d of dates) if (input.checkins.has(d)) logged.add(d);

  return {
    windowDays: dates.length,
    from: dates[dates.length - 1],
    to: dates[0],
    loggedDays: logged.size,
    meals: mealTotals.length
      ? { loggedDays: mealTotals.length, count: input.meals.length, avgCaloriesPerLoggedDay: round(mean(mealTotals.map((x) => x.cal)), 10), avgProteinPerLoggedDay: Math.round(mean(mealTotals.map((x) => x.prot))), byType }
      : null,
    mood: moods.length
      ? { entries: moods.length, average: Math.round(mean(moods.map((x) => x.v)) * 10) / 10, trend: trendOf(pick(moods, olderDates), pick(moods, recentDates), (a, b) => (b - a >= MOOD_TREND_STEP ? "up" : a - b >= MOOD_TREND_STEP ? "down" : false)) }
      : null,
    steps: steps.length
      ? { loggedDays: steps.length, averagePerLoggedDay: round(mean(steps.map((x) => x.v)), 100), trend: trendOf(pick(steps, olderDates), pick(steps, recentDates), (a, b) => (b >= a * (1 + STEPS_TREND_RATIO) ? "up" : b <= a * (1 - STEPS_TREND_RATIO) ? "down" : false)) }
      : null,
    workouts: workouts.length
      ? {
          count: workouts.length,
          totalMinutes: Math.round(minutes),
          perWeek: Math.round((workouts.length / (dates.length / 7)) * 10) / 10,
          byType: [...types.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).slice(0, TOP_WORKOUT_TYPES).map(([type, v]) => ({ type, count: v.count, minutes: Math.round(v.minutes) })),
          byIntensity,
          caloriesBurned: burnedSeen ? round(burned, 10) : null,
        }
      : null,
  };
}

/** Consent is read first; without `aiProcessing` nothing else is read. Only the member's own club wing data is used. */
export async function loadCoachContext(appUid: string, at: Date = new Date()): Promise<CoachContextResult> {
  getAdminApp();
  const db = admin.firestore();
  const prefs = (await db.doc(`users/${appUid}/clubPrefs/main`).get()).data();
  if (prefs?.ai?.aiProcessing !== true) return { consent: false, reason: "no_consent" };

  const wingId = (await db.doc(`users/${appUid}`).get()).data()?.wingId;
  const wing = typeof wingId === "string" && wingId ? (await db.doc(`wings/${wingId}`).get()).data() : undefined;
  if (!wing || wing.isClubWing !== true || !Array.isArray(wing.memberIds) || !wing.memberIds.includes(appUid)) return { consent: false, reason: "no_club_wing" };

  const today = israelDate(at);
  const dates = Array.from({ length: CONTEXT_WINDOW_DAYS }, (_, i) => shiftDate(today, -i));
  const oldest = dates[dates.length - 1];
  const [checkinSnaps, mealsSnap, stepsSnap] = await Promise.all([
    Promise.all(dates.map((d) => db.doc(`wings/${wingId}/checkins/${appUid}_${d}`).get())),
    db.collection(`wings/${wingId}/meals`).where("userId", "==", appUid).orderBy("createdAt", "desc").limit(MEALS_LIMIT).get(),
    db.collection(`wings/${wingId}/steps`).where("userId", "==", appUid).get().catch(() => null),
  ]);

  const checkins = new Map<string, Record<string, unknown>>();
  const stepsByDate = new Map<string, number>();
  checkinSnaps.forEach((s, i) => {
    if (!s.exists) return;
    const c = s.data() as Record<string, unknown>;
    checkins.set(dates[i], c);
    if (finite(c.steps)) stepsByDate.set(dates[i], c.steps);
  });
  stepsSnap?.docs.forEach((d) => {
    const e = d.data();
    if (typeof e.date === "string" && finite(e.steps) && dates.includes(e.date)) stepsByDate.set(e.date, Math.max(stepsByDate.get(e.date) ?? 0, e.steps));
  });

  const meals = mealsSnap.docs.flatMap((d) => {
    const m = d.data();
    const created: Date | undefined = m.createdAt?.toDate?.();
    const date: string | undefined = typeof m.mealDate === "string" ? m.mealDate : created ? israelDate(created) : undefined;
    if (!date || date < oldest || !dates.includes(date)) return [];
    const a = (m.analysis ?? {}) as Record<string, unknown>;
    return [{ date, mealType: typeof m.mealType === "string" && /^[a-z]{3,12}$/.test(m.mealType) ? m.mealType : "snack", calories: finite(a.calories) ? a.calories : 0, protein: finite(a.protein) ? a.protein : 0 }];
  });

  return { consent: true, context: summarize(dates, { checkins, meals, stepsByDate }) };
}

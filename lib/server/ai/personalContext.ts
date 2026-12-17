import { admin, getAdminApp } from "@/lib/firebase/admin";
import { wingpactCoachContext } from "@/lib/server/clubLinkClient";
import type { CoachContext, Trend } from "@/lib/server/coachContext";

export type PersonalContext = CoachContext;

const TRENDS: readonly string[] = ["up", "down", "flat"];
const LABEL = /^[\p{L}\p{N} _-]{1,40}$/u;
const MEAL_TYPE = /^[a-z]{3,12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TYPES = 5;
const MAX_MEAL_TYPES = 8;

const num = (v: unknown, max = 1_000_000): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const trend = (v: unknown): Trend => (typeof v === "string" && TRENDS.includes(v) ? (v as Trend) : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The app answers with numbers and fixed labels only. Everything is rebuilt field by field, so nothing else that arrives can reach the prompt. */
export function parsePersonalContext(raw: unknown): PersonalContext | null {
  const r = obj(raw);
  const c = obj(r?.context);
  if (r?.consent !== true || !c) return null;
  const windowDays = num(c.windowDays, 60), loggedDays = num(c.loggedDays, 60);
  if (windowDays === null || loggedDays === null || typeof c.from !== "string" || typeof c.to !== "string" || !ISO_DATE.test(c.from) || !ISO_DATE.test(c.to)) return null;

  const m = obj(c.meals);
  const meals = m && num(m.loggedDays, 60) !== null && num(m.count, 1000) !== null && num(m.avgCaloriesPerLoggedDay, 20000) !== null && num(m.avgProteinPerLoggedDay, 2000) !== null
    ? {
        loggedDays: num(m.loggedDays, 60)!, count: num(m.count, 1000)!, avgCaloriesPerLoggedDay: num(m.avgCaloriesPerLoggedDay, 20000)!, avgProteinPerLoggedDay: num(m.avgProteinPerLoggedDay, 2000)!,
        byType: Object.fromEntries(Object.entries(obj(m.byType) ?? {}).filter(([k, v]) => MEAL_TYPE.test(k) && num(v, 1000) !== null).slice(0, MAX_MEAL_TYPES).map(([k, v]) => [k, v as number])),
      }
    : null;

  const mo = obj(c.mood);
  const mood = mo && num(mo.entries, 60) !== null && num(mo.average, 5) !== null ? { entries: num(mo.entries, 60)!, average: num(mo.average, 5)!, trend: trend(mo.trend) } : null;

  const st = obj(c.steps);
  const steps = st && num(st.loggedDays, 60) !== null && num(st.averagePerLoggedDay, 200000) !== null ? { loggedDays: num(st.loggedDays, 60)!, averagePerLoggedDay: num(st.averagePerLoggedDay, 200000)!, trend: trend(st.trend) } : null;

  const w = obj(c.workouts);
  const bi = obj(w?.byIntensity);
  const workouts = w && bi && num(w.count, 500) !== null && num(w.totalMinutes, 100000) !== null && num(w.perWeek, 100) !== null
    ? {
        count: num(w.count, 500)!, totalMinutes: num(w.totalMinutes, 100000)!, perWeek: num(w.perWeek, 100)!,
        byType: (Array.isArray(w.byType) ? w.byType : []).flatMap((t) => { const o = obj(t); return o && typeof o.type === "string" && LABEL.test(o.type) && num(o.count, 500) !== null && num(o.minutes, 100000) !== null ? [{ type: o.type, count: num(o.count, 500)!, minutes: num(o.minutes, 100000)! }] : []; }).slice(0, MAX_TYPES),
        byIntensity: { light: num(bi.light, 500) ?? 0, moderate: num(bi.moderate, 500) ?? 0, intense: num(bi.intense, 500) ?? 0 },
        caloriesBurned: num(w.caloriesBurned, 200000),
      }
    : null;

  return { windowDays, from: c.from, to: c.to, loggedDays, meals, mood, steps, workouts };
}

/** The connected member's summary, or null: no connected app account, no consent, no data, slow or failing app. The reply never waits for or depends on it. */
export async function loadPersonalContext(uid: string): Promise<PersonalContext | null> {
  try {
    getAdminApp();
    const seat = (await admin.firestore().doc(`clubWingSeats/${uid}`).get()).data();
    if (seat?.status !== "מחובר" || typeof seat.appUid !== "string" || !seat.appUid) return null;
    const r = await wingpactCoachContext(seat.appUid);
    return r?.ok ? parsePersonalContext(r.json) : null;
  } catch {
    return null;
  }
}

const TREND_HE: Record<string, string> = { up: "עולה", down: "יורדת", flat: "יציבה" };

/** Compact Hebrew lines for the prompt. Only numbers and the fixed labels above. */
export function describePersonalContext(c: PersonalContext): string {
  const lines = [`טווח: ${c.from} עד ${c.to} (${c.windowDays} ימים), ימים שבהם יש תיעוד: ${c.loggedDays}`];
  if (c.meals) lines.push(`ארוחות: תועדו ${c.meals.count} ארוחות ב-${c.meals.loggedDays} ימים, ממוצע ליום מתועד כ-${c.meals.avgCaloriesPerLoggedDay} קלוריות ו-${c.meals.avgProteinPerLoggedDay} גרם חלבון`);
  if (c.mood) lines.push(`מצב רוח (1 עד 5): ממוצע ${c.mood.average} מתוך ${c.mood.entries} דיווחים${c.mood.trend ? `, מגמה ${TREND_HE[c.mood.trend]}` : ""}`);
  if (c.steps) lines.push(`צעדים: ממוצע כ-${c.steps.averagePerLoggedDay} ליום מתועד${c.steps.trend ? `, מגמה ${TREND_HE[c.steps.trend]}` : ""}`);
  if (c.workouts) {
    const types = c.workouts.byType.map((t) => `${t.type} ${t.count}`).join(", ");
    const i = c.workouts.byIntensity;
    lines.push(`אימונים: ${c.workouts.count} אימונים, ${c.workouts.totalMinutes} דקות, כ-${c.workouts.perWeek} בשבוע${types ? `, לפי סוג: ${types}` : ""}, עצימות קלה ${i.light} בינונית ${i.moderate} גבוהה ${i.intense}${c.workouts.caloriesBurned !== null ? `, קלוריות שנשרפו כ-${c.workouts.caloriesBurned}` : ""}`);
  }
  return lines.join("\n");
}

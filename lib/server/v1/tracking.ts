import { createHash } from "crypto";

/**
 * Personal tracking contract (M4 step 1). Principles:
 *  - Personal data belongs to the USER (users/{uid}/...), never to a wing.
 *  - Written only through /api/v1 (server-side authz). Nothing here is client-writable.
 *  - Reading/writing one's own data does NOT depend on any entitlement.
 *  - Weight is never part of a check-in, a projection or a derived value shown to others.
 */
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
export const STEP_SOURCES = ["healthkit", "health_connect", "manual", "club"] as const; // priority order, highest first

type Rule = (v: unknown) => boolean;
const num = (min: number, max: number): Rule => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const int = (min: number, max: number): Rule => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const str = (min: number, max: number): Rule => (v) => typeof v === "string" && v.trim().length >= min && v.length <= max;
const oneOf = (xs: readonly string[]): Rule => (v) => typeof v === "string" && xs.includes(v);
const date: Rule = (v) => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));
const time: Rule = (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const iso: Rule = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v)) && Date.parse(v) < Date.now() + 86_400_000;

export type Parsed<T> = { ok: true; data: T } | { ok: false; reason: string };

function parseWith<T>(body: unknown, schema: Record<string, Rule>, required: string[], extraOk: string[] = []): Parsed<T> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "body" };
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!(k in schema) && !extraOk.includes(k)) return { ok: false, reason: `unknown:${k}` };
  for (const r of required) if (b[r] === undefined) return { ok: false, reason: `missing:${r}` };
  const out: Record<string, unknown> = {};
  for (const [k, rule] of Object.entries(schema)) {
    if (b[k] === undefined) continue;
    if (!rule(b[k])) return { ok: false, reason: `invalid:${k}` };
    out[k] = typeof b[k] === "string" ? (b[k] as string).trim() : b[k];
  }
  return { ok: true, data: out as T };
}

export type MealInput = { mealType: string; mealDate: string; mealTime?: string; occurredAt?: string; description: string; calories: number; protein?: number; carbs?: number; fat?: number; fiber?: number; healthScore?: number; notes?: string; mediaPath?: string };
const mealSchema = (uid: string): Record<string, Rule> => ({
  mealType: oneOf(MEAL_TYPES), mealDate: date, mealTime: time, occurredAt: iso, description: str(1, 300), calories: num(0, 5000),
  protein: num(0, 1000), carbs: num(0, 1000), fat: num(0, 1000), fiber: num(0, 1000), healthScore: num(0, 10), notes: str(1, 500),
  // only the caller's own uploaded meal image path, no URLs
  mediaPath: (v) => typeof v === "string" && new RegExp(`^meals/${uid.replace(/[^\w-]/g, "")}/[\\w.-]{1,120}$`).test(v),
});
export const parseMeal = (body: unknown, uid: string) => parseWith<MealInput>(body, mealSchema(uid), ["mealType", "mealDate", "description", "calories"]);
export const parseMealPatch = (body: unknown, uid: string): Parsed<Partial<MealInput> & { revision: number }> => {
  const r = parseWith<Partial<MealInput> & { revision: number }>(body, { ...mealSchema(uid), revision: int(0, 1e9) }, ["revision"]);
  if (r.ok && Object.keys(r.data).length < 2) return { ok: false, reason: "empty" };
  return r;
};

export type CheckinInput = { localDate: string; mood?: number; energy?: number; waterGlasses?: number; waterMl?: number; mealsCount?: number; focus?: boolean; vegetablesServings?: number; sleepHours?: number; notes?: string; revision?: number };
export const parseCheckin = (body: unknown): Parsed<CheckinInput> => {
  if (typeof body === "object" && body !== null && ("weightKg" in body || "weight" in body)) return { ok: false, reason: "weight_not_allowed_in_checkin" };
  return parseWith<CheckinInput>(body, { localDate: date, mood: int(1, 5), energy: int(1, 5), waterGlasses: int(0, 30), waterMl: int(0, 10000), mealsCount: int(0, 30), focus: (v) => typeof v === "boolean", vegetablesServings: int(0, 30), sleepHours: num(0, 24), notes: str(1, 500), revision: int(0, 1e9) }, ["localDate"]);
};

export type WeightInput = { localDate: string; weightKg: number; occurredAt?: string };
export const parseWeight = (body: unknown) => parseWith<WeightInput>(body, { localDate: date, weightKg: num(20, 400), occurredAt: iso }, ["localDate", "weightKg"]);

export type ActivityInput = { localDate: string; source: string; steps: number; externalId?: string };
export const parseActivity = (body: unknown) => parseWith<ActivityInput>(body, { localDate: date, source: oneOf(STEP_SOURCES), steps: int(0, 100000), externalId: str(1, 80) }, ["localDate", "source", "steps"]);

/** Same-day steps from several sources are NEVER summed: the highest-priority source present wins. */
export function effectiveSteps(bySource: Record<string, number>): { steps: number; source: string } | null {
  for (const s of STEP_SOURCES) if (typeof bySource[s] === "number") return { steps: bySource[s], source: s };
  return null;
}

export function idemId(key: string | null): string | null {
  if (!key) return null;
  if (!/^[\w-]{8,64}$/.test(key)) return null;
  return "idem_" + createHash("sha256").update(key).digest("hex").slice(0, 24);
}

export const encodeCursor = (v: string, id: string) => Buffer.from(JSON.stringify([v, id])).toString("base64url");
export function decodeCursor(c: string | null): [string, string] | null {
  if (!c) return null;
  try { const a = JSON.parse(Buffer.from(c, "base64url").toString()); return Array.isArray(a) && typeof a[0] === "string" && typeof a[1] === "string" ? [a[0], a[1]] : null; } catch { return null; }
}

/** Fields of a meal that may ever be shown to wing members (with shareMeals consent). No notes, no media, no macros beyond calories. */
export const MEAL_SHARE_FIELDS = ["mealType", "mealDate", "mealTime", "description", "calories", "healthScore"] as const;
export function projectMeal(m: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of MEAL_SHARE_FIELDS) if (m[k] !== undefined) out[k] = m[k];
  return out;
}

/** Opaque, wing-scoped member key: lets the UI group items without exposing the uid. */
export const memberKey = (wingId: string, uid: string) => createHash("sha256").update(`${wingId}:${uid}`).digest("hex").slice(0, 12);

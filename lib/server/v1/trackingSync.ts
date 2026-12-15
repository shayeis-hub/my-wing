import { DATE_RE } from "@/lib/server/v1/tracking";

/**
 * App -> club tracking sync (stage 2). Pure helpers, no I/O.
 * The app stores water in LITERS (field `waterGlasses`, a historic misnomer); the club stores canonical millilitres (`waterMl`).
 * Steps always go to the club as source "club" (lowest priority), so a health source on the club side is never overridden or summed.
 */
export const SYNC_MAX_DAYS = 40;
export type SyncDay = { date: string; waterMl?: number; steps?: number; vegetablesServings?: number };

/** Liters (app) -> millilitres, rounded to 10 ml; null when not a usable amount. */
export function litersToMl(l: unknown): number | null {
  if (typeof l !== "number" || !Number.isFinite(l) || l <= 0 || l > 10) return null;
  return Math.round((l * 1000) / 10) * 10;
}

/** Shapes one app check-in document into a sync day; null when it has nothing to send. */
export function dayFromAppCheckin(date: string, c: Record<string, unknown> | undefined): SyncDay | null {
  if (!c || !DATE_RE.test(date)) return null;
  const out: SyncDay = { date };
  const ml = litersToMl(c.waterGlasses); if (ml !== null) out.waterMl = ml;
  if (typeof c.steps === "number" && Number.isInteger(c.steps) && c.steps > 0 && c.steps <= 100000) out.steps = c.steps;
  if (typeof c.vegetablesServings === "number" && Number.isInteger(c.vegetablesServings) && c.vegetablesServings > 0 && c.vegetablesServings <= 30) out.vegetablesServings = c.vegetablesServings;
  return out.waterMl === undefined && out.steps === undefined && out.vegetablesServings === undefined ? null : out;
}

/** Validates the sync body received by the club. Returns null when malformed. */
export function parseSyncDays(v: unknown): SyncDay[] | null {
  if (!Array.isArray(v) || v.length > SYNC_MAX_DAYS) return null;
  const seen = new Set<string>(), out: SyncDay[] = [];
  for (const d of v) {
    if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
    const x = d as Record<string, unknown>;
    for (const k of Object.keys(x)) if (!["date", "waterMl", "steps", "vegetablesServings"].includes(k)) return null;
    if (typeof x.date !== "string" || !DATE_RE.test(x.date) || Number.isNaN(Date.parse(x.date + "T00:00:00Z")) || seen.has(x.date)) return null;
    seen.add(x.date);
    const day: SyncDay = { date: x.date };
    if (x.waterMl !== undefined) { if (!Number.isInteger(x.waterMl) || (x.waterMl as number) < 1 || (x.waterMl as number) > 10000) return null; day.waterMl = x.waterMl as number; }
    if (x.steps !== undefined) { if (!Number.isInteger(x.steps) || (x.steps as number) < 1 || (x.steps as number) > 100000) return null; day.steps = x.steps as number; }
    if (x.vegetablesServings !== undefined) { if (!Number.isInteger(x.vegetablesServings) || (x.vegetablesServings as number) < 1 || (x.vegetablesServings as number) > 30) return null; day.vegetablesServings = x.vegetablesServings as number; }
    out.push(day);
  }
  return out;
}

/**
 * Which check-in fields to write on the club side. A field is written only when the app's value CHANGED since the last sync
 * (`syncedFromApp` remembers it), so something the member edited in the club stays until the app reports a new value.
 * Returns null when nothing changes.
 */
export function planCheckinWrite(existing: Record<string, any> | undefined, day: SyncDay): { fields: Record<string, number>; synced: Record<string, number> } | null {
  const last: Record<string, number> = existing?.syncedFromApp ?? {};
  const fields: Record<string, number> = {}, synced: Record<string, number> = { ...last };
  for (const k of ["waterMl", "vegetablesServings"] as const) {
    const v = day[k];
    if (v === undefined || last[k] === v) continue;
    fields[k] = v; synced[k] = v;
  }
  return Object.keys(fields).length ? { fields, synced } : null;
}

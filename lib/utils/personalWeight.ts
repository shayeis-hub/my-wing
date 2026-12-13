// M4 step 2a: dual-write of weight to the personal store (users/{uid}/trackWeights via /api/v1).
// Pure and injectable (no Firebase imports) so every failure path is unit-testable. OFF unless the build sets
// NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE=1; with the flag off nothing here is called and no /api/v1 request is made.
import type { WeightLog } from "@/types";

// The default MUST read the literal `process.env.NEXT_PUBLIC_...` property: Next.js inlines only that exact form into the
// browser bundle (passing the whole `process.env` object yields an empty shim in the browser, i.e. the flag could never turn on).
export const dualWriteEnabled = (flag: string | undefined = process.env.NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE): boolean => flag === "1";

/**
 * Stable record id: the same id the M4 migration plan would produce for this legacy document
 * (legacy_w_{wingId}_{legacyDocId}, legacyDocId = {uid}_{date}), so a later backfill upserts the SAME document
 * and never duplicates it. One personal record per (wing, date), exactly like the legacy store.
 */
export const personalWeightId = (wingId: string, uid: string, date: string) => `legacy_w_${wingId}_${uid}_${date}`;

export class WeightPartialSaveError extends Error {
  readonly code = "weight_personal_copy_pending";
  constructor(readonly id: string, readonly cause2?: unknown) {
    super("Weight saved in the wing; the personal copy is pending and will be retried");
  }
}

export type PendingStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const PREFIX = "wp_pending_weight_";
export type PendingWeight = { id: string; uid: string; date: string; weightKg: number; at: number };

/** Latest value per id: a newer save of the same date replaces the pending one, so a retry can never resurrect an old value. */
export function stashPending(store: PendingStore, p: PendingWeight): void { try { store.setItem(PREFIX + p.id, JSON.stringify(p)); } catch { /* storage blocked */ } }
export function clearPendingIf(store: PendingStore, id: string, at: number): void {
  try { const raw = store.getItem(PREFIX + id); if (raw && JSON.parse(raw).at === at) store.removeItem(PREFIX + id); } catch { /* ignore */ }
}
export function listPending(store: Storage): PendingWeight[] {
  const out: PendingWeight[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k?.startsWith(PREFIX)) continue;
    try { const p = JSON.parse(store.getItem(k) ?? "null"); if (p && typeof p.id === "string" && typeof p.uid === "string" && typeof p.date === "string" && typeof p.weightKg === "number") out.push(p); } catch { /* skip corrupt */ }
  }
  return out;
}

export type PutPersonal = (id: string, body: { localDate: string; weightKg: number }) => Promise<void>;

/**
 * Legacy first (it is today's source of truth), then the personal copy.
 *  - legacy fails            -> throws that error; nothing is written to the personal store.
 *  - legacy ok, personal ok  -> resolves "both".
 *  - legacy ok, personal bad -> the value is stashed locally (latest per id) and WeightPartialSaveError is thrown; a retry
 *    (flushPending or simply saving again) re-sends the same id, which is an upsert, so there is no duplicate.
 */
export async function saveWeightDual(a: {
  enabled: boolean; wingId: string; entry: { userId: string; date: string; weightKg: number };
  legacy: () => Promise<void>; put: PutPersonal; store?: PendingStore; now?: () => number;
}): Promise<"legacy" | "both"> {
  await a.legacy();
  if (!a.enabled) return "legacy";
  const id = personalWeightId(a.wingId, a.entry.userId, a.entry.date);
  const at = (a.now ?? Date.now)();
  if (a.store) stashPending(a.store, { id, uid: a.entry.userId, date: a.entry.date, weightKg: a.entry.weightKg, at });
  try { await a.put(id, { localDate: a.entry.date, weightKg: a.entry.weightKg }); }
  catch (e) { throw new WeightPartialSaveError(id, e); }
  if (a.store) clearPendingIf(a.store, id, at);
  return "both";
}

/** Retries pending personal copies of THIS user only. Safe to call repeatedly (upsert by stable id). */
export async function flushPending(a: { enabled: boolean; uid: string; store: Storage; put: PutPersonal }): Promise<number> {
  if (!a.enabled || !a.uid) return 0;
  let sent = 0;
  for (const p of listPending(a.store)) {
    if (p.uid !== a.uid) continue; // another user's draft stays on the device, never sent
    try { await a.put(p.id, { localDate: p.date, weightKg: p.weightKg }); clearPendingIf(a.store, p.id, p.at); sent++; } catch { /* stays pending */ }
  }
  return sent;
}

export type PersonalWeightItem = { id: string; localDate: string; weightKg: number; createdAt?: string; updatedAt?: string };
/** Personal record -> the shape the existing history code merges. Carries a toMillis so mergeWeightLogs' "latest write wins" applies. */
export function toWeightLog(it: PersonalWeightItem, uid: string): WeightLog {
  const t = Date.parse(it.updatedAt ?? it.createdAt ?? "") || 0;
  return { id: it.id, userId: uid, userName: "", date: it.localDate, weightKg: it.weightKg, createdAt: { toMillis: () => t, seconds: Math.floor(t / 1000) } as unknown as WeightLog["createdAt"] };
}

/** Reads the caller's own personal weights (follows the cursor, bounded). Throws on any failure so the caller can flag partial history. */
export async function fetchPersonalWeights(get: (cursor: string | null) => Promise<{ items: PersonalWeightItem[]; nextCursor: string | null }>, uid: string, maxPages = 20): Promise<WeightLog[]> {
  const out: WeightLog[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const r = await get(cursor);
    for (const it of r.items) if (it && typeof it.localDate === "string" && typeof it.weightKg === "number") out.push(toWeightLog(it, uid));
    if (!r.nextCursor) return out;
    cursor = r.nextCursor;
  }
  throw new Error("personal weight history too long to load");
}

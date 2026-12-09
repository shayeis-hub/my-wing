import { admin, getAdminApp } from "@/lib/firebase/admin";

/**
 * Daily AI usage limits. Defaults live here, but can be overridden at runtime
 * (no deploy) by writing the Firestore doc `config/limits` — it is not readable
 * or writable by clients (no rule => deny), only by the Admin SDK / console.
 *
 * Example doc: { free: { mealPhotos: 3, mealText: 10 },
 *                premium: { mealPhotos: 15, mealText: 30 }, closeDay: 3 }
 */
export type Limits = {
  free: { mealPhotos: number; mealText: number };
  premium: { mealPhotos: number; mealText: number };
  closeDay: number;
};

export const DEFAULT_LIMITS: Limits = {
  free: { mealPhotos: 3, mealText: 10 },
  premium: { mealPhotos: 15, mealText: 30 },
  closeDay: 3,
};

const TTL_MS = 60_000;
let cache: { at: number; value: Limits } | null = null;

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d);

export function mergeLimits(raw: Record<string, any> | undefined): Limits {
  const d = DEFAULT_LIMITS;
  return {
    free: { mealPhotos: num(raw?.free?.mealPhotos, d.free.mealPhotos), mealText: num(raw?.free?.mealText, d.free.mealText) },
    premium: { mealPhotos: num(raw?.premium?.mealPhotos, d.premium.mealPhotos), mealText: num(raw?.premium?.mealText, d.premium.mealText) },
    closeDay: num(raw?.closeDay, d.closeDay),
  };
}

export async function getLimits(): Promise<Limits> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  let value = DEFAULT_LIMITS;
  try {
    getAdminApp();
    const snap = await admin.firestore().doc("config/limits").get();
    value = mergeLimits(snap.exists ? snap.data() : undefined);
  } catch {
    // Config unreadable: fall back to the safe defaults rather than failing the request.
  }
  cache = { at: Date.now(), value };
  return value;
}

export function resetLimitsCache() {
  cache = null;
}

/** Atomically reserves `amount` of `field` for `uid` on `date`. False (nothing written) if it would exceed `limit`. */
export async function reserveUsage(uid: string, date: string, field: string, amount: number, limit: number): Promise<boolean> {
  getAdminApp();
  const db = admin.firestore();
  const ref = db.doc(`users/${uid}/dailyUsage/${date}`);
  return db.runTransaction(async (tx) => {
    const current = ((await tx.get(ref)).data()?.[field] as number | undefined) ?? 0;
    if (current + amount > limit) return false;
    tx.set(ref, { [field]: admin.firestore.FieldValue.increment(amount), date }, { merge: true });
    return true;
  });
}

/**
 * Atomically gives back a reservation. Never takes the counter below zero, so a
 * duplicated release cannot mint extra quota. Best-effort: a failure here keeps the
 * (already counted) usage, which is the safe direction.
 */
export async function releaseUsage(uid: string, date: string, field: string, amount: number): Promise<void> {
  try {
    getAdminApp();
    const db = admin.firestore();
    const ref = db.doc(`users/${uid}/dailyUsage/${date}`);
    await db.runTransaction(async (tx) => {
      const current = ((await tx.get(ref)).data()?.[field] as number | undefined) ?? 0;
      if (current <= 0) return;
      tx.set(ref, { [field]: Math.max(0, current - amount) }, { merge: true });
    });
  } catch { /* best-effort */ }
}

/** Failed attempts that are refunded per user per hour; beyond this the usage stays counted. */
export const REFUNDS_PER_HOUR = 10;

/**
 * One-shot refund of a reservation after an internal/provider failure. Returns a function that
 * refunds at most once (no double release) and only while the user is under REFUNDS_PER_HOUR,
 * so repeated failures still consume quota and stay rate limited.
 */
export function makeRefund(uid: string, date: string, field: string, amount: number): () => Promise<boolean> {
  let done = false;
  return async () => {
    if (done) return false;
    done = true;
    if (!(await allowRate(`refund:${field}:${uid}`, REFUNDS_PER_HOUR, 3600).catch(() => false))) return false;
    await releaseUsage(uid, date, field, amount);
    return true;
  };
}

/** Fixed-window rate limit backed by Firestore (works across serverless instances). True = allowed. */
export async function allowRate(key: string, max: number, windowSec: number): Promise<boolean> {
  getAdminApp();
  const db = admin.firestore();
  const bucket = Math.floor(Date.now() / 1000 / windowSec);
  const safe = key.replace(/[^\w:.-]/g, "_").slice(0, 120);
  const ref = db.doc(`rateLimits/${safe}_${bucket}`);
  return db.runTransaction(async (tx) => {
    const n = ((await tx.get(ref)).data()?.n as number | undefined) ?? 0;
    if (n >= max) return false;
    tx.set(ref, { n: n + 1, expiresAt: new Date((bucket + 2) * windowSec * 1000) });
    return true;
  });
}

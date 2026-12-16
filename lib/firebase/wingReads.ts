import { auth } from "@/lib/firebase/config";
import type { DailyCheckin, Meal, StepsEntry, Wing, WingPost } from "@/types";

/**
 * Consent-filtered reads of other members' wing data via /api/v1/wings/:id/* (server applies clubPrefs sharing).
 * Active only when NEXT_PUBLIC_SHARING_V2=1; with the flag off no screen calls this and behaviour is unchanged.
 * The default MUST read the literal `process.env.NEXT_PUBLIC_...` property so Next.js inlines it.
 */
export const sharingV2 = (flag: string | undefined = process.env.NEXT_PUBLIC_SHARING_V2): boolean => flag === "1";

async function call<T>(wingId: string, route: string, qs = ""): Promise<T[]> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not signed in");
  const res = await fetch(`/api/v1/wings/${encodeURIComponent(wingId)}/${route}${qs}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j?.message ?? `HTTP ${res.status}`), { code: res.status === 403 ? "permission-denied" : "unavailable" });
  return j.items as T[];
}

/** Firestore-Timestamp look-alike so existing screens (toDate, toMillis, seconds) keep working. */
const ts = (ms: number | null | undefined) => {
  const m = typeof ms === "number" ? ms : 0;
  return { toDate: () => new Date(m), toMillis: () => m, seconds: Math.floor(m / 1000), _seconds: Math.floor(m / 1000), nanoseconds: 0 } as unknown as import("firebase/firestore").Timestamp;
};
const fix = <T extends { createdAtMs?: number | null }>(o: T) => ({ ...o, createdAt: ts(o.createdAtMs) });

const normMeal = (m: Record<string, unknown>): Meal => {
  const x = fix(m as { createdAtMs?: number }) as unknown as Meal;
  x.analysis = { ...{ protein: 0, carbs: 0, fat: 0, fiber: 0, items: [], healthScore: 0 }, ...(x.analysis as object) } as unknown as Meal["analysis"];
  return x;
};

export const projMeals = (wingId: string, limit = 200) => call<Record<string, unknown>>(wingId, "meals", `?limit=${limit}`).then((l) => l.map(normMeal));
export const projCheckins = (wingId: string, from: string, to = from) =>
  call<Record<string, unknown>>(wingId, "checkins", from === to ? `?date=${from}` : `?from=${from}&to=${to}`).then((l) => l.map((c) => fix(c as { createdAtMs?: number }) as unknown as DailyCheckin));
export const projSteps = (wingId: string, from: string, to = from) =>
  call<Record<string, unknown>>(wingId, "steps", from === to ? `?date=${from}` : `?from=${from}&to=${to}`).then((l) => l.map((s) => fix(s as { createdAtMs?: number }) as unknown as StepsEntry));
export const projPosts = (wingId: string, limit = 50) => call<Record<string, unknown>>(wingId, "posts", `?limit=${limit}`).then((l) => l.map((p) => fix(p as { createdAtMs?: number }) as unknown as WingPost));

type ProjMember = { uid: string; displayName: string; photoURL: string | null; progressShared: boolean };
/** Replaces member names/photos with what the viewer may see; on failure everyone else becomes anonymous (never the raw names). */
export async function maskWingMembers(wing: Wing, selfUid: string | undefined): Promise<Wing> {
  let by = new Map<string, ProjMember>();
  try { by = new Map((await call<ProjMember>(wing.id, "members")).map((m) => [m.uid, m])); } catch { /* fall through to anonymous */ }
  return {
    ...wing,
    members: wing.members.map((m) => {
      if (m.uid === selfUid) return m;
      const p = by.get(m.uid);
      return { ...m, displayName: p?.displayName ?? "מישהו במבנה", photoURL: p?.photoURL ?? undefined, stepsToday: p?.progressShared ? m.stepsToday : undefined };
    }),
  };
}

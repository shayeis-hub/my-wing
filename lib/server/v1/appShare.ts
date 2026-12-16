import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, withAuth } from "@/lib/server/v1/http";
import { DEFAULT_PREFERENCES, type Preferences } from "@/lib/server/v1/preferences";

/**
 * Consent-aware read projections of a wing's own data (wings/{id}/meals|checkins|steps|posts and the member list).
 * Same source of truth as /v1/wings/:id/feed: users/{uid}/clubPrefs/main, privacy by default (a missing doc shares nothing).
 * The caller's own items are always returned in full. Other members' items are filtered and reduced to an allow-list
 * AT READ TIME, so revoking consent takes effect on the next request and there are no stored copies.
 */

export const ANON_NAME = "מישהו במבנה";
export type Sharing = Preferences["sharing"];
const MAX_MEMBERS = 100;

export type WingCtx = { uid: string; wingId: string; memberIds: string[]; names: Map<string, { name: string; photo?: string }>; sharing: Map<string, Sharing>; db: FirebaseFirestore.Firestore };

const ms = (t: unknown): number | null => {
  const x = t as { toMillis?: () => number; seconds?: number; _seconds?: number } | null;
  if (!x) return null;
  if (typeof x.toMillis === "function") return x.toMillis();
  const s = x.seconds ?? x._seconds;
  return typeof s === "number" ? s * 1000 : null;
};

/** Verifies membership (same 403 for "no such wing"), loads every member's consent once. */
export function withWing(req: Request, params: Promise<{ id: string }>, fn: (c: WingCtx, requestId: string) => Promise<Response>) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await params;
    if (!/^[\w-]{1,64}$/.test(id)) return fail(req, 403, "forbidden", "Not a member", requestId);
    getAdminApp();
    const db = admin.firestore();
    const wing = await db.doc(`wings/${id}`).get();
    const memberIds: string[] = wing.exists && Array.isArray(wing.data()?.memberIds) ? wing.data()!.memberIds.slice(0, MAX_MEMBERS) : [];
    if (!memberIds.includes(uid)) return fail(req, 403, "forbidden", "Not a member", requestId);
    const names = new Map<string, { name: string; photo?: string }>();
    for (const m of (wing.data()?.members ?? []) as { uid: string; displayName?: string; photoURL?: string }[]) names.set(m.uid, { name: m.displayName ?? "", photo: m.photoURL });
    const sharing = new Map<string, Sharing>();
    await Promise.all(memberIds.map(async (m) => {
      const s = (await db.doc(`users/${m}/clubPrefs/main`).get()).data()?.sharing ?? {};
      sharing.set(m, { ...DEFAULT_PREFERENCES.sharing, ...s });
    }));
    return fn({ uid, wingId: id, memberIds, names, sharing, db }, requestId);
  });
}

const can = (c: WingCtx, owner: string, key: keyof Sharing) => owner === c.uid || c.sharing.get(owner)?.[key] === true;
/** Display name of a member as the viewer may see it. */
export const nameFor = (c: WingCtx, owner: string, stored?: string) => (can(c, owner, "shareName") ? stored || c.names.get(owner)?.name || ANON_NAME : ANON_NAME);

export function projectMember(c: WingCtx, m: string) {
  const shown = can(c, m, "shareName");
  return { uid: m, mine: m === c.uid, displayName: nameFor(c, m), photoURL: shown ? c.names.get(m)?.photo ?? null : null, progressShared: can(c, m, "shareProgress") };
}

const pick = (o: Record<string, unknown>, keys: string[]) => { const r: Record<string, unknown> = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; };

/** null = not visible to this viewer. */
export function projectMeal(c: WingCtx, id: string, d: Record<string, unknown>): Record<string, unknown> | null {
  const owner = String(d.userId ?? "");
  if (!owner || !can(c, owner, "shareMeals")) return null;
  const base = { id, userName: nameFor(c, owner, String(d.userName ?? "")), createdAtMs: ms(d.createdAt) };
  if (owner === c.uid) return { ...d, ...base, createdAt: undefined };
  const a = (d.analysis ?? {}) as Record<string, unknown>;
  const photo = c.sharing.get(owner)?.sharePhotos === true && d.visibility !== "private" && typeof d.imagePath === "string";
  return {
    ...pick(d, ["wingId", "userId", "mealType", "mealTime", "mealDate", "comments", "reactions"]), ...base,
    analysis: pick(a, ["description", "calories", "healthScore"]),
    ...(photo ? { imagePath: d.imagePath } : {}),
  };
}

export function projectCheckin(c: WingCtx, id: string, d: Record<string, unknown>): Record<string, unknown> | null {
  const owner = String(d.userId ?? "");
  if (!owner || !can(c, owner, "shareProgress")) return null;
  const base = { id, userName: nameFor(c, owner, String(d.userName ?? "")), createdAtMs: ms(d.createdAt) };
  if (owner === c.uid) return { ...d, ...base, createdAt: undefined };
  // Never: mood, notes, workouts, day summary, eating window, legacy weight.
  return { ...pick(d, ["wingId", "userId", "date", "waterGlasses", "vegetablesServings", "steps", "encouragements", "reactions"]), ...base };
}

export function projectSteps(c: WingCtx, id: string, d: Record<string, unknown>): Record<string, unknown> | null {
  const owner = String(d.userId ?? "");
  if (!owner || !can(c, owner, "shareProgress")) return null;
  return { ...pick(d, ["wingId", "userId", "date", "steps"]), id, userName: nameFor(c, owner, String(d.userName ?? "")), createdAtMs: ms(d.createdAt) };
}

/** Posts are a deliberate act, so they stay visible; only the author's identity follows shareName. */
export function projectPost(c: WingCtx, id: string, d: Record<string, unknown>): Record<string, unknown> {
  const owner = String(d.userId ?? "");
  const shown = can(c, owner, "shareName");
  return { ...d, id, userName: nameFor(c, owner, String(d.userName ?? "")), userPhotoURL: shown ? d.userPhotoURL ?? null : null, createdAtMs: ms(d.createdAt), createdAt: undefined };
}

export const listJson = (req: Request, items: unknown[], requestId: string) => json(req, 200, { items, requestId }, requestId);

import {
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  updateDoc,
  deleteDoc,
  increment,
  onSnapshot,
  type Unsubscribe,
} from "firebase/firestore";
import type { OwnWeightHistory } from "@/lib/utils/weightHistory";
import { mergeWeightLogs } from "@/lib/utils/weightHistory";
import { dualWriteEnabled, fetchPersonalWeights, flushPending, saveWeightDual, type PersonalWeightItem } from "@/lib/utils/personalWeight";
export { WeightPartialSaveError } from "@/lib/utils/personalWeight";
import { CLIENT_BUILD } from "@/lib/clientBuild";
import { clearDraft, clearDraftIf, stashDraft, readDraft, pendingDraftIds, draftAction } from "@/lib/utils/checkinDraft";
import { db, auth } from "./config";
import { sharingV2, projMeals, projCheckins, projSteps, projPosts, maskWingMembers } from "./wingReads";

const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => dayStr(new Date(Date.now() - n * 86_400_000));
import type {
  Wing,
  Meal,
  DailyCheckin,
  Encouragement,
  Reaction,
  ReactionType,
  DailyPrompt,
  PromptResponse,
  WingPost,
  StepsEntry,
  Challenge,
  Trophy,
  WingMember,
  WeightLog,
  Subscription,
} from "@/types";
import { nanoid } from "@/lib/utils/nanoid";

// ── Wings ────────────────────────────────────────────────────────────────────

// Normalizes old wing documents (createdBy→ownerId, missing members array)
function normalizeWing(data: Record<string, unknown>, id: string): Wing {
  const memberIds = Array.isArray(data.memberIds) ? (data.memberIds as string[]) : [];
  const members = Array.isArray(data.members)
    ? (data.members as WingMember[])
    : memberIds.map((uid) => ({ uid, displayName: uid.slice(0, 8) }));
  return {
    ...(data as Omit<Wing, "id" | "ownerId" | "members" | "memberIds">),
    id,
    ownerId: (data.ownerId ?? data.createdBy ?? "") as string,
    members,
    memberIds,
    name: (data.name ?? "") as string,
    inviteToken: (data.inviteToken ?? "") as string,
  } as Wing;
}

export async function createWing(
  ownerId: string,
  ownerName: string,
  name: string
): Promise<Wing> {
  const inviteToken = nanoid(10);
  const wingRef = doc(collection(db, "wings"));
  const wing: Omit<Wing, "id"> = {
    name,
    ownerId,
    memberIds: [ownerId],
    members: [{ uid: ownerId, displayName: ownerName }],
    inviteToken,
    createdAt: serverTimestamp() as Wing["createdAt"],
  };
  await setDoc(wingRef, wing);
  await updateDoc(doc(db, "users", ownerId), { wingId: wingRef.id });
  return { ...wing, id: wingRef.id };
}

export async function joinWing(
  token: string,
  userId: string,
  displayName: string,
  photoURL?: string
): Promise<Wing | null> {
  const q = query(collection(db, "wings"), where("inviteToken", "==", token));
  const snap = await getDocs(q);
  if (snap.empty) return null;

  const wingDoc = snap.docs[0];
  const member: WingMember = { uid: userId, displayName, ...(photoURL ? { photoURL } : {}) };
  await updateDoc(wingDoc.ref, {
    memberIds: arrayUnion(userId),
    members: arrayUnion(member),
  });
  await updateDoc(doc(db, "users", userId), { wingId: wingDoc.id });
  return normalizeWing(wingDoc.data() as Record<string, unknown>, wingDoc.id);
}

export async function updateUserStepsGoal(uid: string, stepsGoal: number): Promise<void> {
  await updateDoc(doc(db, "users", uid), { "profile.stepsGoal": stepsGoal });
}

export async function updateUserWeight(uid: string, weightKg: number): Promise<void> {
  await updateDoc(doc(db, "users", uid), { "profile.weightKg": weightKg });
}

export async function saveUserTimezone(uid: string, timezone: string): Promise<void> {
  await updateDoc(doc(db, "users", uid), { timezone });
}

export async function updateNotificationPrefs(
  uid: string,
  prefs: import("@/types").NotificationPrefs,
): Promise<void> {
  await setDoc(doc(db, "users", uid), { notificationPrefs: prefs }, { merge: true });
}

export async function updateActiveWing(uid: string, wingId: string): Promise<void> {
  await updateDoc(doc(db, "users", uid), { wingId });
}

export async function getWingsByIds(wingIds: string[]): Promise<{ id: string; name: string }[]> {
  if (!wingIds.length) return [];
  const results = await Promise.all(
    wingIds.map((id) => getDoc(doc(db, "wings", id)))
  );
  return results
    .filter((s) => s.exists())
    .map((s) => ({ id: s.id, name: (s.data() as { name?: string }).name ?? s.id }));
}

export async function renameWing(wingId: string, name: string): Promise<void> {
  await updateDoc(doc(db, "wings", wingId), { name });
}

export async function regenerateInviteToken(wingId: string): Promise<string> {
  const token = nanoid(10);
  await updateDoc(doc(db, "wings", wingId), { inviteToken: token });
  return token;
}

// Moved to app/api/wing/sync-member (server route, Admin SDK) — firestore.rules
// no longer lets a client write members/memberIds directly on a wing doc
// (see wings/{wingId}'s update rule). See components/layout/AuthGuard.tsx
// for the new call site.

export async function getWing(wingId: string): Promise<Wing | null> {
  const snap = await getDoc(doc(db, "wings", wingId));
  return snap.exists() ? { ...(snap.data() as Omit<Wing, "id">), id: snap.id } : null;
}

/**
 * B-1: a listener on a wing the user just left (or switched away from) gets permission-denied
 * before React's effect cleanup unsubscribes it. That is expected, not an app error: swallow it
 * (and tell the caller) instead of surfacing an uncaught Firestore error.
 */
export function listenerError(label: string, onError?: (e: unknown) => void) {
  return (e: unknown) => {
    const code = (e as { code?: string } | null)?.code;
    if (code !== "permission-denied") console.warn(`[firestore] ${label} listener error`, e);
    onError?.(e);
  };
}

export function subscribeToWing(
  wingId: string,
  cb: (wing: Wing) => void,
  onError?: (e: unknown) => void
): Unsubscribe {
  return onSnapshot(doc(db, "wings", wingId), (snap) => {
    if (!snap.exists()) return;
    const w = normalizeWing(snap.data() as Record<string, unknown>, snap.id);
    // Sharing V2: names/photos of other members follow their consent. Never deliver the raw list first.
    if (sharingV2()) maskWingMembers(w, auth.currentUser?.uid).then(cb, () => onError?.(new Error("mask failed")));
    else cb(w);
  }, listenerError("wing", onError));
}

// ── Meals ─────────────────────────────────────────────────────────────────────

export async function addMeal(
  wingId: string,
  meal: Omit<Meal, "id" | "createdAt">
): Promise<string> {
  const ref = await addDoc(collection(db, "wings", wingId, "meals"), {
    ...meal,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function addMealComment(
  wingId: string,
  mealId: string,
  comment: Encouragement
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "meals", mealId), {
    comments: arrayUnion(comment),
  });
}

export async function deleteMealComment(
  wingId: string,
  mealId: string,
  comment: Encouragement
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "meals", mealId), {
    comments: arrayRemove(comment),
  });
}

export async function updateMeal(
  wingId: string,
  mealId: string,
  updates: Partial<Pick<Meal, "analysis" | "mealType" | "mealTime" | "notes">>
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "meals", mealId), updates);
}

export async function deleteMeal(wingId: string, mealId: string): Promise<void> {
  await deleteDoc(doc(db, "wings", wingId, "meals", mealId));
}

export async function getWingMeals(wingId: string, limitN = 20): Promise<Meal[]> {
  if (sharingV2()) return (await projMeals(wingId, limitN)).slice(0, limitN);
  const q = query(
    collection(db, "wings", wingId, "meals"),
    orderBy("createdAt", "desc"),
    limit(limitN)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Meal, "id">), id: d.id }));
}

export function subscribeToMeals(
  wingId: string,
  cb: (meals: Meal[]) => void,
  onError?: (e: unknown) => void
): Unsubscribe {
  if (sharingV2()) {
    // Consent is applied server-side, so there is no live listener: poll, and refresh when the app returns to the foreground.
    let stopped = false;
    const load = () => projMeals(wingId, 200).then((m) => { if (!stopped) cb(m); }, (e) => { if (!stopped) listenerError("meals", onError)(e); });
    const onVis = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") load(); };
    load();
    const timer = setInterval(onVis, 20_000);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
    return () => { stopped = true; clearInterval(timer); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis); };
  }
  const q = query(
    collection(db, "wings", wingId, "meals"),
    orderBy("createdAt", "desc"),
    limit(200)
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => ({ ...(d.data() as Omit<Meal, "id">), id: d.id })));
  }, listenerError("meals", onError));
}

// ── Check-ins ─────────────────────────────────────────────────────────────────

export async function saveCheckin(
  wingId: string,
  checkin: Omit<DailyCheckin, "id" | "createdAt">
): Promise<void> {
  const id = `${checkin.userId}_${checkin.date}`;
  // S-13 step 2: weight is personal data and lives in weightLogs only. Never write it
  // to the wing-readable check-in, whatever the caller passed.
  const { weightKg: _dropWeight, ...safeCheckin } = checkin as typeof checkin & { weightKg?: number };
  void _dropWeight;
  const payload = { ...safeCheckin, clientBuild: CLIENT_BUILD };
  // Write-ahead: the draft is stored BEFORE the write, so a write that stays pending (offline) and
  // is lost when the tab closes is still recovered by flushPendingCheckins on the next load.
  // It is cleared only by the save that wrote it, and only after the server acknowledged it.
  const at = typeof window !== "undefined" ? stashDraft(window.localStorage, wingId, id, payload) : 0;
  await setDoc(doc(db, "wings", wingId, "checkins", id), { ...payload, createdAt: serverTimestamp() });
  if (typeof window !== "undefined") clearDraftIf(window.localStorage, id, at);
  // Sync steps to the steps collection so leaderboard stays consistent (best-effort)
  if (checkin.steps) {
    try {
      await setDoc(doc(db, "wings", wingId, "steps", id), {
        wingId,
        userId: checkin.userId,
        userName: checkin.userName,
        date: checkin.date,
        steps: checkin.steps,
        createdAt: serverTimestamp(),
      });
    } catch {
      // non-critical — checkin was saved, leaderboard sync failed silently
    }
  }
}

/** Retries check-ins whose save failed earlier (offline/interrupted). Safe to call repeatedly. */
export async function flushPendingCheckins(uid: string): Promise<number> {
  if (typeof window === "undefined" || !uid) return 0;
  let sent = 0;
  for (const id of pendingDraftIds(window.localStorage)) {
    const d = readDraft(window.localStorage, id);
    if (!d) { clearDraft(window.localStorage, id); continue; }
    try {
      const cur = await getDoc(doc(db, "wings", d.wingId, "checkins", id));
      const c = cur.exists() ? (cur.data() as { createdAt?: { toMillis?: () => number } }).createdAt : undefined;
      const act = draftAction(d, uid, cur.exists() ? (c?.toMillis ? c.toMillis() : 0) : null);
      if (act === "skip-other-user") continue; // stays on the device, never sent or shown to this user
      if (act === "drop-server-newer") { clearDraft(window.localStorage, id); continue; }
      await saveCheckin(d.wingId, d.checkin as Omit<DailyCheckin, "id" | "createdAt">);
      sent++;
    } catch { /* stays stashed for the next attempt */ }
  }
  return sent;
}

export async function getTodayCheckin(
  wingId: string,
  userId: string,
  date: string
): Promise<DailyCheckin | null> {
  const id = `${userId}_${date}`;
  // Another member's check-in is only available through the consent-aware API.
  if (sharingV2() && auth.currentUser?.uid !== userId) {
    return (await projCheckins(wingId, date)).find((c) => c.userId === userId) ?? null;
  }
  const snap = await getDoc(doc(db, "wings", wingId, "checkins", id));
  return snap.exists()
    ? { ...(snap.data() as Omit<DailyCheckin, "id">), id: snap.id }
    : null;
}

export function subscribeTodayCheckin(
  wingId: string,
  userId: string,
  date: string,
  cb: (checkin: DailyCheckin | null) => void,
  onError?: (e: unknown) => void
): Unsubscribe {
  const id = `${userId}_${date}`;
  return onSnapshot(doc(db, "wings", wingId, "checkins", id), (snap) => {
    cb(snap.exists() ? { ...(snap.data() as Omit<DailyCheckin, "id">), id: snap.id } : null);
  }, listenerError("checkin", onError));
}

export async function getWingCheckins(
  wingId: string,
  date: string
): Promise<DailyCheckin[]> {
  if (sharingV2()) return projCheckins(wingId, date);
  const q = query(
    collection(db, "wings", wingId, "checkins"),
    where("date", "==", date)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    ...(d.data() as Omit<DailyCheckin, "id">),
    id: d.id,
  }));
}

export async function getMonthCheckins(
  wingId: string,
  yearMonth: string
): Promise<DailyCheckin[]> {
  if (sharingV2()) {
    const [y, m] = yearMonth.split("-").map(Number);
    return projCheckins(wingId, `${yearMonth}-01`, `${yearMonth}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`);
  }
  const q = query(
    collection(db, "wings", wingId, "checkins"),
    where("date", ">=", `${yearMonth}-01`),
    where("date", "<=", `${yearMonth}-31`)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    ...(d.data() as Omit<DailyCheckin, "id">),
    id: d.id,
  }));
}

export async function addEncouragement(
  wingId: string,
  checkinId: string,
  encouragement: Encouragement
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "checkins", checkinId), {
    encouragements: arrayUnion(encouragement),
  });
}

export async function deleteEncouragement(
  wingId: string,
  checkinId: string,
  encouragement: Encouragement
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "checkins", checkinId), {
    encouragements: arrayRemove(encouragement),
  });
}

// ── Reactions ─────────────────────────────────────────────────────────────────
// One reaction per user per item. If user clicks same type → remove. Different type → replace.
async function toggleReactionGeneric(
  docPath: string[],
  current: Reaction[] | undefined,
  userId: string,
  userName: string,
  type: ReactionType,
): Promise<Reaction[]> {
  const existing = (current ?? []).find((r) => r.userId === userId);
  const withoutMine = (current ?? []).filter((r) => r.userId !== userId);
  const next: Reaction[] = existing && existing.type === type
    ? withoutMine // toggle off
    : [...withoutMine, { userId, userName, type, createdAt: Date.now() }];
  await updateDoc(doc(db, ...(docPath as [string, ...string[]])), { reactions: next });
  return next;
}

export async function toggleMealReaction(
  wingId: string,
  mealId: string,
  current: Reaction[] | undefined,
  userId: string,
  userName: string,
  type: ReactionType,
): Promise<Reaction[]> {
  return toggleReactionGeneric(["wings", wingId, "meals", mealId], current, userId, userName, type);
}

export async function toggleCheckinReaction(
  wingId: string,
  checkinId: string,
  current: Reaction[] | undefined,
  userId: string,
  userName: string,
  type: ReactionType,
): Promise<Reaction[]> {
  return toggleReactionGeneric(["wings", wingId, "checkins", checkinId], current, userId, userName, type);
}

export async function togglePromptReaction(
  wingId: string,
  promptId: string,
  current: Reaction[] | undefined,
  userId: string,
  userName: string,
  type: ReactionType,
): Promise<Reaction[]> {
  return toggleReactionGeneric(["wings", wingId, "prompts", promptId], current, userId, userName, type);
}

// ── Daily Prompts ─────────────────────────────────────────────────────────────
export async function getTodayPrompt(wingId: string, date: string): Promise<DailyPrompt | null> {
  const snap = await getDoc(doc(db, "wings", wingId, "prompts", date));
  if (!snap.exists()) return null;
  return { id: snap.id, ...(snap.data() as Omit<DailyPrompt, "id">) };
}

export async function createDailyPrompt(
  wingId: string,
  date: string,
  question: string,
  questionId: number,
): Promise<DailyPrompt> {
  const data = {
    wingId,
    date,
    question,
    questionId,
    responses: [] as PromptResponse[],
    reactions: [] as Reaction[],
    createdAt: serverTimestamp(),
  };
  await setDoc(doc(db, "wings", wingId, "prompts", date), data, { merge: false });
  return { id: date, ...data } as unknown as DailyPrompt;
}

export async function addPromptResponse(
  wingId: string,
  promptDate: string,
  response: PromptResponse,
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "prompts", promptDate), {
    responses: arrayUnion(response),
  });
}

export async function deletePromptResponse(
  wingId: string,
  promptDate: string,
  response: PromptResponse,
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "prompts", promptDate), {
    responses: arrayRemove(response),
  });
}

export async function getRecentPrompts(wingId: string, days: number = 14): Promise<DailyPrompt[]> {
  const snap = await getDocs(
    query(collection(db, "wings", wingId, "prompts"), orderBy("date", "desc"), limit(days)),
  );
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DailyPrompt, "id">) }));
}

// ── Wing Posts (social feed) ──────────────────────────────────────────────────
export async function createWingPost(
  wingId: string,
  post: Omit<WingPost, "id" | "createdAt">,
): Promise<string> {
  const ref = await addDoc(collection(db, "wings", wingId, "posts"), {
    ...post,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function getWingPosts(wingId: string, max: number = 50): Promise<WingPost[]> {
  if (sharingV2()) return projPosts(wingId, Math.min(max, 100));
  const snap = await getDocs(
    query(collection(db, "wings", wingId, "posts"), orderBy("createdAt", "desc"), limit(max)),
  );
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WingPost, "id">) }));
}

export async function deleteWingPost(wingId: string, postId: string): Promise<void> {
  await deleteDoc(doc(db, "wings", wingId, "posts", postId));
}

export async function addPostComment(
  wingId: string,
  postId: string,
  comment: Encouragement,
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "posts", postId), {
    comments: arrayUnion(comment),
  });
}

export async function deletePostComment(
  wingId: string,
  postId: string,
  comment: Encouragement
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "posts", postId), {
    comments: arrayRemove(comment),
  });
}

export async function togglePostReaction(
  wingId: string,
  postId: string,
  current: Reaction[] | undefined,
  userId: string,
  userName: string,
  type: ReactionType,
): Promise<Reaction[]> {
  return toggleReactionGeneric(["wings", wingId, "posts", postId], current, userId, userName, type);
}

// ── Steps ─────────────────────────────────────────────────────────────────────

export async function saveSteps(
  wingId: string,
  entry: Omit<StepsEntry, "id" | "createdAt">
): Promise<void> {
  const id = `${entry.userId}_${entry.date}`;
  await setDoc(doc(db, "wings", wingId, "steps", id), {
    ...entry,
    createdAt: serverTimestamp(),
  });
  // Sync steps to the checkin doc so calendar and daily summary stay consistent
  await setDoc(
    doc(db, "wings", wingId, "checkins", id),
    { steps: entry.steps },
    { merge: true }
  );
}

export async function getUserTodayMeals(
  wingId: string,
  userId: string,
  date: string
): Promise<Meal[]> {
  if (sharingV2()) {
    return (await projMeals(wingId, 200)).filter((m) => m.userId === userId && (m.mealDate ? m.mealDate === date : dayStr(m.createdAt.toDate()) === date))
      .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
  }
  const q = query(
    collection(db, "wings", wingId, "meals"),
    where("userId", "==", userId)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => ({ ...(d.data() as Omit<Meal, "id">), id: d.id }))
    .filter((m) => {
      // mealDate is set for retroactive meals — use it first to avoid affecting today's window
      if (m.mealDate) return m.mealDate === date;
      const ts = m.createdAt as unknown as { toDate?: () => Date; _seconds?: number };
      if (!ts) return false;
      const d = ts.toDate ? ts.toDate() : new Date((ts._seconds ?? 0) * 1000);
      return d.toISOString().slice(0, 10) === date;
    })
    .sort((a, b) => {
      const toMs = (m: Meal) => {
        const ts = m.createdAt as unknown as { toDate?: () => Date; _seconds?: number };
        return ts?.toDate ? ts.toDate().getTime() : (ts?._seconds ?? 0) * 1000;
      };
      return toMs(a) - toMs(b);
    });
}

export async function getWingSteps(
  wingId: string,
  date: string
): Promise<StepsEntry[]> {
  if (sharingV2()) return projSteps(wingId, date);
  const q = query(
    collection(db, "wings", wingId, "steps"),
    where("date", "==", date)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    ...(d.data() as Omit<StepsEntry, "id">),
    id: d.id,
  }));
}

// ── Weight logs ───────────────────────────────────────────────────────────────

/** Authenticated call to the personal-store API (same origin). Only used when the dual-write flag is on. */
async function personalApi(method: "GET" | "PUT", path: string, body?: unknown): Promise<any> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not signed in");
  const res = await fetch(`/api/v1/me/weights${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message ?? j?.message ?? `HTTP ${res.status}`);
  return j;
}
const putPersonalWeight = (id: string, body: { localDate: string; weightKg: number }) => personalApi("PUT", `/${encodeURIComponent(id)}`, body).then(() => undefined);

/**
 * Saves the wing weight log (unchanged) and, ONLY when NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE=1, the personal copy.
 * With the flag off this is exactly the previous behaviour and makes no /api/v1 call. If the wing write succeeds and the
 * personal copy fails it throws WeightPartialSaveError (never silent); the value is kept locally and retried by
 * flushPendingWeights or by saving again (same id, upsert, no duplicate).
 */
export async function saveWeightLog(
  wingId: string,
  entry: { userId: string; userName: string; date: string; weightKg: number }
): Promise<void> {
  const id = `${entry.userId}_${entry.date}`;
  await saveWeightDual({
    enabled: dualWriteEnabled(), wingId, entry,
    legacy: async () => { await setDoc(doc(db, "wings", wingId, "weightLogs", id), { ...entry, createdAt: serverTimestamp() }); },
    put: putPersonalWeight,
    store: typeof window !== "undefined" ? window.localStorage : undefined,
  });
}

/** Retries personal weight copies that failed earlier (this user only). No-op when the flag is off. */
export async function flushPendingWeights(uid: string): Promise<number> {
  if (typeof window === "undefined" || !dualWriteEnabled()) return 0;
  return flushPending({ enabled: true, uid, store: window.localStorage, put: putPersonalWeight });
}

/** The signed-in user's own weight for one date (weightLogs only; never the wing check-in). */
export async function getOwnWeightForDate(wingId: string, userId: string, date: string): Promise<number | null> {
  const snap = await getDoc(doc(db, "wings", wingId, "weightLogs", `${userId}_${date}`));
  const w = snap.exists() ? (snap.data() as { weightKg?: number }).weightKg : undefined;
  return typeof w === "number" ? w : null;
}

/**
 * B-2: the user's OWN weight history across every wing they have ever been in (users/{uid}.wingId +
 * wingIds), so history never depends on the current wing or on switching/leaving. Allowed by the
 * owner-only rule (resource.userId == uid), which does not require membership. One entry per date;
 * if the same date exists in several wings the most recently written one wins.
 * Interim client-side bridge until the personal store (users/{uid}/trackWeights via /api/v1) replaces it.
 */
export async function getOwnWeightHistory(wingIds: (string | undefined)[], userId: string): Promise<OwnWeightHistory> {
  const ids = [...new Set(wingIds.filter((x): x is string => !!x))];
  let partial = false;
  const lists = await Promise.all(ids.map((w) => getWeightHistory(w, userId).catch(() => { partial = true; return [] as WeightLog[]; })));
  // Flag on: also read the personal store (survives leaving a wing). A failure marks the history partial, never an empty success.
  if (dualWriteEnabled()) {
    const mine = await fetchPersonalWeights((cursor) => personalApi("GET", `?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`) as Promise<{ items: PersonalWeightItem[]; nextCursor: string | null }>, userId).catch(() => { partial = true; return [] as WeightLog[]; });
    lists.push(mine);
  }
  const docsRead = lists.reduce((n, l) => n + l.length, 0);
  return { logs: mergeWeightLogs(lists.flat()), partial, queries: ids.length + (dualWriteEnabled() ? 1 : 0), docsRead };
}

export async function getWeightHistory(
  wingId: string,
  userId: string
): Promise<WeightLog[]> {
  const q = query(
    collection(db, "wings", wingId, "weightLogs"),
    where("userId", "==", userId),
    orderBy("date", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    ...(d.data() as Omit<WeightLog, "id">),
    id: d.id,
  }));
}

export async function getUserCheckinDates(
  wingId: string,
  userId: string,
  days = 60
): Promise<string[]> {
  if (sharingV2()) {
    const list = await projCheckins(wingId, daysAgo(Math.min(days, 62) - 1), daysAgo(0));
    return list.filter((c) => c.userId === userId).map((c) => c.date).sort().reverse().slice(0, days);
  }
  const q = query(
    collection(db, "wings", wingId, "checkins"),
    where("userId", "==", userId),
    orderBy("date", "desc"),
    limit(days)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => (d.data() as { date: string }).date);
}

// ── Challenges ────────────────────────────────────────────────────────────────

export async function saveChallenge(
  wingId: string,
  challenge: Omit<Challenge, "id" | "createdAt">
): Promise<void> {
  const ref = doc(collection(db, "wings", wingId, "challenges"));
  await setDoc(ref, { ...challenge, createdAt: serverTimestamp() });
  await updateDoc(doc(db, "wings", wingId), { activeChallenge: { ...challenge, id: ref.id } });
}

export async function getWingChallenges(wingId: string): Promise<Challenge[]> {
  const snap = await getDocs(collection(db, "wings", wingId, "challenges"));
  const challenges = snap.docs.map((d) => ({ ...(d.data() as Omit<Challenge, "id">), id: d.id }));
  // Sort newest first in JS (avoids composite index requirement)
  return challenges.sort((a, b) => {
    const aTime = a.createdAt?.seconds ?? 0;
    const bTime = b.createdAt?.seconds ?? 0;
    return bTime - aTime;
  });
}

export async function getChallenge(wingId: string, challengeId: string): Promise<Challenge | null> {
  const snap = await getDoc(doc(db, "wings", wingId, "challenges", challengeId));
  if (!snap.exists()) return null;
  return { ...(snap.data() as Omit<Challenge, "id">), id: snap.id };
}

export async function getWingCheckinsRange(
  wingId: string,
  startDate: string,
  endDate: string
): Promise<DailyCheckin[]> {
  if (sharingV2()) return projCheckins(wingId, startDate, endDate);
  const q = query(
    collection(db, "wings", wingId, "checkins"),
    where("date", ">=", startDate),
    where("date", "<=", endDate)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...(d.data() as Omit<DailyCheckin, "id">), id: d.id }));
}

export async function getWingStepsRange(
  wingId: string,
  startDate: string,
  endDate: string
): Promise<StepsEntry[]> {
  if (sharingV2()) return projSteps(wingId, startDate, endDate);
  const q = query(
    collection(db, "wings", wingId, "steps"),
    where("date", ">=", startDate),
    where("date", "<=", endDate)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...(d.data() as Omit<StepsEntry, "id">), id: d.id }));
}

export async function updateChallengeProgress(
  wingId: string,
  challengeId: string,
  userId: string,
  value: number
): Promise<void> {
  await updateDoc(doc(db, "wings", wingId, "challenges", challengeId), {
    [`progress.${userId}`]: value,
  });
}

// Moved to app/api/wing/finish-challenge (server route, Admin SDK, one
// atomic batch) — this used to be 2+N sequential client writes, and the
// trophy write for any winner other than whoever clicked "finish" was
// silently rejected by firestore.rules (a client can only write its own
// user doc), AFTER the challenge had already been marked finished. Found
// via QA, 2026-09 — see the server route for the full explanation.
export async function finishChallenge(
  wingId: string,
  challengeId: string
): Promise<{ winners: string[] }> {
  // Progress is no longer sent — the server recomputes it independently
  // from real steps/checkins data (or the stored progress map for manual
  // challenge types), since trusting a client-supplied value let any
  // member fabricate a win (found via QA, 2026-09). See the server route.
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not signed in");
  const res = await fetch("/api/wing/finish-challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ wingId, challengeId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  // Callers use this to show the finish result immediately instead of
  // waiting on a refetch (see app/(app)/challenges/[id]/page.tsx — the
  // winner used to only appear after a manual page refresh; found via QA,
  // 2026-09).
  return { winners: body.winners ?? [] };
}

// ── Subscription & daily usage ────────────────────────────────────────────────

export async function getUserPlan(uid: string): Promise<Subscription | null> {
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  const data = snap.data() as { subscription?: Subscription };
  return data.subscription ?? null;
}

export async function saveUserSubscription(
  uid: string,
  subscription: Subscription
): Promise<void> {
  await updateDoc(doc(db, "users", uid), { subscription });
}

export async function getDailyMealCount(uid: string, date: string): Promise<number> {
  const snap = await getDoc(doc(db, "users", uid, "dailyUsage", date));
  if (!snap.exists()) return 0;
  const data = snap.data() as { mealPhotos?: number };
  return data.mealPhotos ?? 0;
}

export async function incrementDailyMealCount(uid: string, date: string): Promise<void> {
  const ref = doc(db, "users", uid, "dailyUsage", date);
  await setDoc(ref, { mealPhotos: increment(1), date }, { merge: true });
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Recent encouragements / comments received                                 */
/*  Aggregates across checkins + meals + posts so the dashboard can surface  */
/*  what teammates wrote to the user, in one place.                          */
/* ────────────────────────────────────────────────────────────────────────── */

export interface RecentEncouragement {
  type: "checkin" | "meal" | "post";
  authorName: string;
  authorId: string;
  text: string;
  createdAt: number;      // ms since epoch
  link: string;           // route to navigate to
  contextLabel?: string;
  reactions?: Reaction[];
  // For toggling reactions on this specific encouragement
  parentDocId: string;    // mealId / "userId_date" / postId
  encKey: string;         // `${authorId}_${createdAt}` — unique per encouragement
}

export async function getRecentEncouragementsForUser(
  wingId: string,
  userId: string,
  days: number = 7
): Promise<RecentEncouragement[]> {
  const since = Date.now() - days * 86400 * 1000;

  // Build dateStr list for last N days
  const dates: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.now() - i * 86400000);
    dates.push(d.toISOString().split("T")[0]);
  }

  // Fire all reads in parallel
  const [checkinDocs, mealsSnap, postsSnap] = await Promise.all([
    Promise.all(
      dates.map((d) => getDoc(doc(db, "wings", wingId, "checkins", `${userId}_${d}`)))
    ),
    getDocs(query(collection(db, "wings", wingId, "meals"), where("userId", "==", userId))),
    getDocs(query(collection(db, "wings", wingId, "posts"), where("userId", "==", userId))),
  ]);

  const items: RecentEncouragement[] = [];

  // Checkins
  for (const snap of checkinDocs) {
    if (!snap.exists()) continue;
    const data = snap.data() as DailyCheckin;
    for (const enc of data.encouragements ?? []) {
      if (enc.authorId === userId) continue;          // skip own replies
      if ((enc.createdAt as number) < since) continue;
      items.push({
        type: "checkin",
        authorName: enc.authorName,
        authorId: enc.authorId,
        text: enc.text,
        createdAt: enc.createdAt as number,
        link: `/checkin?date=${data.date}`,
        contextLabel: data.date,
        reactions: enc.reactions ?? [],
        parentDocId: snap.id,
        encKey: `${enc.authorId}_${enc.createdAt}`,
      });
    }
  }

  // Meals
  for (const m of mealsSnap.docs) {
    const md = m.data() as Meal;
    for (const c of md.comments ?? []) {
      if (c.authorId === userId) continue;
      if ((c.createdAt as number) < since) continue;
      items.push({
        type: "meal",
        authorName: c.authorName,
        authorId: c.authorId,
        text: c.text,
        createdAt: c.createdAt as number,
        link: `/meals?meal=${m.id}`,
        contextLabel: md.analysis?.description?.slice(0, 30),
        reactions: c.reactions ?? [],
        parentDocId: m.id,
        encKey: `${c.authorId}_${c.createdAt}`,
      });
    }
  }

  // Posts
  for (const p of postsSnap.docs) {
    const pd = p.data() as WingPost;
    for (const c of pd.comments ?? []) {
      if (c.authorId === userId) continue;
      if ((c.createdAt as number) < since) continue;
      items.push({
        type: "post",
        authorName: c.authorName,
        authorId: c.authorId,
        text: c.text,
        createdAt: c.createdAt as number,
        link: "/feed",
        reactions: c.reactions ?? [],
        parentDocId: p.id,
        encKey: `${c.authorId}_${c.createdAt}`,
      });
    }
  }

  items.sort((a, b) => b.createdAt - a.createdAt);
  return items;
}

// Toggle reaction on a specific encouragement/comment inside a parent doc
export async function toggleEncouragementReaction(
  wingId: string,
  parentType: "checkin" | "meal" | "post",
  parentDocId: string,
  encKey: string,          // `${authorId}_${createdAt}`
  reaction: Reaction,
  fieldName: "encouragements" | "comments",
): Promise<Reaction[]> {
  const collectionName =
    parentType === "checkin" ? "checkins" :
    parentType === "meal"    ? "meals" : "posts";

  const ref = doc(db, "wings", wingId, collectionName, parentDocId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return [];

  const data = snap.data() as Record<string, unknown>;
  const arr: Encouragement[] = (data[fieldName] as Encouragement[] | undefined) ?? [];

  const updated = arr.map((enc) => {
    const key = `${enc.authorId}_${enc.createdAt}`;
    if (key !== encKey) return enc;
    const existing = enc.reactions ?? [];
    const mine = existing.find((r) => r.userId === reaction.userId && r.type === reaction.type);
    return {
      ...enc,
      reactions: mine
        ? existing.filter((r) => !(r.userId === reaction.userId && r.type === reaction.type))
        : [...existing, reaction],
    };
  });

  await updateDoc(ref, { [fieldName]: updated });

  const updatedEnc = updated.find((enc) => `${enc.authorId}_${enc.createdAt}` === encKey);
  return updatedEnc?.reactions ?? [];
}

// ── Group Energy ──────────────────────────────────────────────────────────────

export interface GroupEnergy {
  checkinsToday: number;    // members who checked in today
  mealsTodayCount: number;  // meals logged today across wing
  streakDays: number;       // consecutive days with at least 1 checkin
  newActivity: number;      // encouragements + reactions in last 24h
}

export async function getGroupEnergy(wingId: string, memberCount: number): Promise<GroupEnergy> {
  const todayStr = new Date().toISOString().split("T")[0];
  const since24h = Date.now() - 86_400_000;

  if (sharingV2()) {
    // Only what members share is visible, so counts reflect shared activity (own always included).
    const days = Array.from({ length: 60 }, (_, i) => daysAgo(i));
    const [today, meals, range] = await Promise.all([projCheckins(wingId, todayStr), projMeals(wingId, 200), projCheckins(wingId, days[59], days[0])]);
    const have = new Set(range.map((c) => c.date));
    let streak = 0;
    for (const d of days) { if (!have.has(d)) break; streak++; }
    const recent = today.flatMap((c) => c.encouragements ?? []).filter((e) => (e.createdAt as number) >= since24h).length;
    return { checkinsToday: today.length, mealsTodayCount: meals.filter((m) => m.mealDate === todayStr).length, streakDays: streak, newActivity: recent };
  }
  const [checkinsSnap, mealsSnap] = await Promise.all([
    getDocs(query(collection(db, "wings", wingId, "checkins"), where("date", "==", todayStr))),
    getDocs(query(collection(db, "wings", wingId, "meals"), where("mealDate", "==", todayStr))),
  ]);

  const checkinsToday = checkinsSnap.size;
  const mealsTodayCount = mealsSnap.size;

  // Streak: count consecutive days backwards with at least 1 checkin
  let streakDays = 0;
  const d = new Date();
  for (let i = 0; i < 60; i++) {
    const dateStr = new Date(d.getTime() - i * 86_400_000).toISOString().split("T")[0];
    const snap = await getDocs(query(
      collection(db, "wings", wingId, "checkins"),
      where("date", "==", dateStr),
    ));
    if (snap.empty) break;
    streakDays++;
  }

  // New activity: count encouragements across checkins in last 24h
  let newActivity = 0;
  checkinsSnap.forEach((doc) => {
    const data = doc.data() as DailyCheckin;
    for (const enc of data.encouragements ?? []) {
      if ((enc.createdAt as number) >= since24h) newActivity++;
    }
  });

  return { checkinsToday, mealsTodayCount, streakDays, newActivity };
}

// ── Member profile ────────────────────────────────────────────────────────────

export async function getMemberRecentMeals(wingId: string, userId: string, limitN = 10): Promise<Meal[]> {
  // orderBy + limit(limitN) directly, instead of an unordered limit(50) cut
  // then sorted/re-cut in JS — the old version could silently drop the
  // actual most-recent meals if this user had logged more than 50 total
  // (found via QA, 2026-09). Already covered by the existing
  // userId+createdAt composite index in firestore.indexes.json.
  if (sharingV2()) return (await projMeals(wingId, 200)).filter((m) => m.userId === userId).slice(0, limitN);
  const snap = await getDocs(
    query(
      collection(db, "wings", wingId, "meals"),
      where("userId", "==", userId),
      orderBy("createdAt", "desc"),
      limit(limitN)
    )
  );
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Meal, "id">), id: d.id }));
}

export interface WallMessage {
  id: string;
  wingId: string;
  targetUserId: string;
  authorId: string;
  authorName: string;
  text: string;
  /** Set when this message quotes a card in the dietitian chat (a meal, a post or an earlier message). */
  replyTo?: { kind: "msg" | "meal" | "post"; id: string; preview: string; author: string };
  createdAt: import("firebase/firestore").Timestamp;
}

export async function addWallMessage(wingId: string, msg: Omit<WallMessage, "id" | "createdAt">): Promise<string> {
  const ref = await addDoc(collection(db, "wings", wingId, "wallMessages"), {
    ...msg,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function deleteWallMessage(wingId: string, msgId: string): Promise<void> {
  await deleteDoc(doc(db, "wings", wingId, "wallMessages", msgId));
}

// ── Coach (business) dashboard ──────────────────────────────────────────────────

export interface CoachInvite {
  id: string;
  code: string;
  coachId: string;
  type: "private" | "group";
  label: string | null;
  active: boolean;
  usedCount: number;
}

export interface CoachClient {
  uid: string;
  displayName: string;
  photoURL?: string;
  wingId: string;
  wingName: string;
  isPrivate: boolean;
}

/** All wings owned by the coach. */
export async function getCoachWings(coachId: string): Promise<Wing[]> {
  const snap = await getDocs(query(collection(db, "wings"), where("ownerId", "==", coachId)));
  return snap.docs.map((d) => normalizeWing(d.data(), d.id));
}

/** All clients across the coach's wings (excludes the coach). */
export async function getCoachClients(coachId: string): Promise<CoachClient[]> {
  const wings = await getCoachWings(coachId);
  const clients: CoachClient[] = [];
  for (const w of wings) {
    for (const m of w.members) {
      if (m.uid === coachId) continue;
      clients.push({
        uid: m.uid,
        displayName: m.displayName,
        photoURL: m.photoURL,
        wingId: w.id,
        wingName: w.name,
        isPrivate: (w as Wing & { isPrivateCoachWing?: boolean }).isPrivateCoachWing === true,
      });
    }
  }
  return clients;
}

/** Active private invite codes created by the coach. */
export async function getCoachInvites(coachId: string): Promise<CoachInvite[]> {
  const snap = await getDocs(query(collection(db, "coachInvites"), where("coachId", "==", coachId)));
  return snap.docs
    .map((d) => ({ ...(d.data() as Omit<CoachInvite, "id">), id: d.id }))
    .filter((i) => i.active);
}

export async function getWallMessages(wingId: string, targetUserId: string, limitN = 10): Promise<WallMessage[]> {
  // orderBy + limit(limitN) directly — see getMemberRecentMeals above for
  // why (found via QA, 2026-09). Needs the new targetUserId+createdAt
  // composite index added to firestore.indexes.json.
  const snap = await getDocs(
    query(
      collection(db, "wings", wingId, "wallMessages"),
      where("targetUserId", "==", targetUserId),
      orderBy("createdAt", "desc"),
      limit(limitN)
    )
  );
  return snap.docs.map((d) => ({ ...(d.data() as Omit<WallMessage, "id">), id: d.id }));
}

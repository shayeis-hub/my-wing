import { auth } from "@/lib/firebase/config";

export const SHARING_KEYS = ["shareName", "shareMeals", "sharePhotos", "shareProgress"] as const;
export type SharingKey = (typeof SHARING_KEYS)[number];
export type SharingState = Record<SharingKey, boolean> & { revision: number };

async function call(method: "GET" | "PUT", body?: unknown): Promise<{ status: number; j: any }> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not signed in");
  const res = await fetch("/api/v1/me/preferences", {
    method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, j: await res.json().catch(() => ({})) };
}
const toState = (j: any): SharingState => ({
  shareName: j.sharing?.shareName === true, shareMeals: j.sharing?.shareMeals === true,
  sharePhotos: j.sharing?.sharePhotos === true, shareProgress: j.sharing?.shareProgress === true, revision: j.revision ?? 0,
});

/** Same source of truth as the club portal (users/{uid}/clubPrefs/main). Missing doc = everything private. */
export async function loadSharing(): Promise<SharingState> {
  const { status, j } = await call("GET");
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return toState(j);
}

/** Returns the new state, or { conflict: true } when another device changed it first (caller reloads). */
export async function saveSharing(revision: number, patch: Partial<Record<SharingKey, boolean>>): Promise<SharingState | { conflict: true }> {
  const { status, j } = await call("PUT", { revision, sharing: patch });
  if (status === 409) return { conflict: true };
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return toState(j);
}

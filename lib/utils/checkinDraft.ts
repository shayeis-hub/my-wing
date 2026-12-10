// Local draft of a check-in whose save failed (offline, rejected, interrupted), so it is never lost.
// Pure helpers over an injectable Storage so they are unit-testable. weightKg is never kept in a draft
// (S-13: weight lives in weightLogs only).
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = (id: string) => `wp_pending_checkin_${id}`;

export function stashDraft(store: DraftStore, wingId: string, id: string, checkin: Record<string, unknown>, at: number = Date.now()): number {
  const { weightKg: _w, createdAt: _c, ...rest } = checkin;
  void _w; void _c;
  try { store.setItem(KEY(id), JSON.stringify({ wingId, checkin: rest, at })); } catch { /* storage full/blocked */ }
  return at;
}

/** Clears the draft only if it is still the one written by this save (a newer save keeps its own draft). */
export function clearDraftIf(store: DraftStore, id: string, at: number): void {
  const d = readDraft(store, id);
  if (d && d.at === at) clearDraft(store, id);
}

export type Draft = { wingId: string; checkin: Record<string, unknown>; at: number };

/**
 * Decide what to do with a stashed draft. Never send another user's draft, never overwrite a newer
 * server copy (saved from another device after this draft was stashed).
 */
export function draftAction(d: Draft, uid: string, serverCreatedMs: number | null): "send" | "skip-other-user" | "drop-server-newer" {
  if (d.checkin.userId !== uid) return "skip-other-user";
  if (serverCreatedMs !== null && serverCreatedMs > d.at) return "drop-server-newer";
  return "send";
}

export function readDraft(store: DraftStore, id: string): Draft | null {
  try {
    const raw = store.getItem(KEY(id));
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (typeof d?.wingId !== "string" || typeof d?.checkin !== "object" || !d.checkin) return null;
    return { wingId: d.wingId, checkin: d.checkin as Record<string, unknown>, at: typeof d.at === "number" ? d.at : 0 };
  } catch { return null; }
}

export function clearDraft(store: DraftStore, id: string): void {
  try { store.removeItem(KEY(id)); } catch { /* ignore */ }
}

export function pendingDraftIds(store: Storage): string[] {
  const out: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith("wp_pending_checkin_")) out.push(k.slice("wp_pending_checkin_".length));
  }
  return out;
}

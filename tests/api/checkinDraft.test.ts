import { describe, it, expect } from "vitest";
import { stashDraft, readDraft, clearDraft, pendingDraftIds } from "@/lib/utils/checkinDraft";

function mem(): Storage {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() } as Storage;
}
describe("S-13 step 3: local check-in draft never loses data", () => {
  it("keeps every field, drops weightKg and createdAt", () => {
    const s = mem();
    stashDraft(s, "w1", "u_2026-12-10", { userId: "u", date: "2026-12-10", waterGlasses: 2, vegetablesServings: 3, notes: "n", mood: 4, workouts: [{ done: true }], weightKg: 80, createdAt: 1 });
    const d = readDraft(s, "u_2026-12-10")!;
    expect(d.wingId).toBe("w1");
    expect(d.checkin).toEqual({ userId: "u", date: "2026-12-10", waterGlasses: 2, vegetablesServings: 3, notes: "n", mood: 4, workouts: [{ done: true }] });
  });
  it("lists pending drafts, clears after success, ignores corrupt entries", () => {
    const s = mem();
    stashDraft(s, "w1", "a", { x: 1 }); stashDraft(s, "w1", "b", { x: 2 });
    s.setItem("wp_pending_checkin_bad", "{not json");
    expect(pendingDraftIds(s).sort()).toEqual(["a", "b", "bad"]);
    expect(readDraft(s, "bad")).toBeNull();
    clearDraft(s, "a");
    expect(readDraft(s, "a")).toBeNull();
    expect(pendingDraftIds(s).sort()).toEqual(["b", "bad"]);
  });
  it("a latest stash replaces the previous one for the same check-in (no duplicates)", () => {
    const s = mem();
    stashDraft(s, "w1", "a", { v: 1 }); stashDraft(s, "w1", "a", { v: 2 });
    expect(readDraft(s, "a")!.checkin).toEqual({ v: 2 });
    expect(pendingDraftIds(s)).toEqual(["a"]);
  });
});

import { draftAction } from "@/lib/utils/checkinDraft";
describe("draftAction: no cross-user exposure, no overwrite of newer data", () => {
  const d = { wingId: "w", checkin: { userId: "alice" }, at: 1000 };
  it("never sends another user's draft", () => expect(draftAction(d, "bob", null)).toBe("skip-other-user"));
  it("sends when no server copy or server copy is older", () => { expect(draftAction(d, "alice", null)).toBe("send"); expect(draftAction(d, "alice", 500)).toBe("send"); });
  it("drops the draft when the server copy is newer", () => expect(draftAction(d, "alice", 2000)).toBe("drop-server-newer"));
});

import { clearDraftIf } from "@/lib/utils/checkinDraft";
describe("write-ahead draft: only the save that wrote it clears it", () => {
  it("an older save acknowledging late does not erase a newer pending draft", () => {
    const s = mem();
    const at1 = stashDraft(s, "w", "id", { v: 1 }, 100);
    const at2 = stashDraft(s, "w", "id", { v: 2 }, 200);
    clearDraftIf(s, "id", at1);
    expect(readDraft(s, "id")!.checkin).toEqual({ v: 2 });
    clearDraftIf(s, "id", at2);
    expect(readDraft(s, "id")).toBeNull();
  });
});

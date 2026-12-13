import { describe, it, expect } from "vitest";
import { dualWriteEnabled, personalWeightId, saveWeightDual, flushPending, listPending, fetchPersonalWeights, toWeightLog, WeightPartialSaveError } from "@/lib/utils/personalWeight";
import { mergeWeightLogs } from "@/lib/utils/weightHistory";

class MemStore implements Storage {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
// A fake personal store keyed by id: upsert semantics exactly like PUT /me/weights/{id}.
const mkPersonal = () => {
  const docs = new Map<string, { localDate: string; weightKg: number }>();
  let failNext = 0, calls = 0;
  return { docs, calls: () => calls, failNext: (n = 1) => { failNext = n; }, put: async (id: string, b: { localDate: string; weightKg: number }) => { calls++; if (failNext > 0) { failNext--; throw new Error("network"); } docs.set(id, { ...b }); } };
};
const entry = (o: Partial<{ userId: string; date: string; weightKg: number }> = {}) => ({ userId: "alice", date: "2027-02-10", weightKg: 80, ...o });

describe("flag", () => {
  it("is off unless the build sets exactly 1", () => {
    expect(dualWriteEnabled(undefined)).toBe(false);
    expect(dualWriteEnabled("0")).toBe(false);
    expect(dualWriteEnabled("true")).toBe(false);
    expect(dualWriteEnabled("1")).toBe(true);
  });
  it("flag off: only the legacy write runs; the personal API is never called and nothing is stashed", async () => {
    const p = mkPersonal(), store = new MemStore(); let legacy = 0;
    const r = await saveWeightDual({ enabled: false, wingId: "w1", entry: entry(), legacy: async () => { legacy++; }, put: p.put, store });
    expect(r).toBe("legacy"); expect(legacy).toBe(1); expect(p.calls()).toBe(0); expect(store.length).toBe(0);
  });
  it("flag off: a legacy failure surfaces exactly as before", async () => {
    const p = mkPersonal();
    await expect(saveWeightDual({ enabled: false, wingId: "w1", entry: entry(), legacy: async () => { throw new Error("denied"); }, put: p.put })).rejects.toThrow("denied");
    expect(p.calls()).toBe(0);
  });
});

describe("dual write", () => {
  it("success writes both, under the stable id, and leaves nothing pending", async () => {
    const p = mkPersonal(), store = new MemStore(); const legacy: string[] = [];
    const r = await saveWeightDual({ enabled: true, wingId: "w1", entry: entry(), legacy: async () => { legacy.push("alice_2027-02-10"); }, put: p.put, store });
    expect(r).toBe("both");
    expect([...p.docs.keys()]).toEqual(["legacy_w_w1_alice_2027-02-10"]);
    expect(p.docs.get("legacy_w_w1_alice_2027-02-10")).toEqual({ localDate: "2027-02-10", weightKg: 80 });
    expect(store.length).toBe(0);
  });
  it("legacy fails: error surfaces, the personal store is untouched, nothing is stashed", async () => {
    const p = mkPersonal(), store = new MemStore();
    await expect(saveWeightDual({ enabled: true, wingId: "w1", entry: entry(), legacy: async () => { throw new Error("permission-denied"); }, put: p.put, store })).rejects.toThrow("permission-denied");
    expect(p.calls()).toBe(0); expect(p.docs.size).toBe(0); expect(store.length).toBe(0);
  });
  it("personal fails after legacy succeeded: a clear WeightPartialSaveError, the value is kept and retryable", async () => {
    const p = mkPersonal(), store = new MemStore(); let legacy = 0;
    p.failNext();
    const err = await saveWeightDual({ enabled: true, wingId: "w1", entry: entry(), legacy: async () => { legacy++; }, put: p.put, store }).catch((e) => e);
    expect(err).toBeInstanceOf(WeightPartialSaveError);
    expect(err.code).toBe("weight_personal_copy_pending");
    expect(legacy).toBe(1); expect(p.docs.size).toBe(0);
    expect(listPending(store)).toMatchObject([{ id: "legacy_w_w1_alice_2027-02-10", uid: "alice", weightKg: 80 }]);
  });
  it("retry by flush completes the personal copy once and clears the pending entry; flushing again adds nothing", async () => {
    const p = mkPersonal(), store = new MemStore(); p.failNext();
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry(), legacy: async () => {}, put: p.put, store }).catch(() => {});
    expect(await flushPending({ enabled: true, uid: "alice", store, put: p.put })).toBe(1);
    expect(p.docs.size).toBe(1); expect(listPending(store)).toHaveLength(0);
    expect(await flushPending({ enabled: true, uid: "alice", store, put: p.put })).toBe(0);
    expect(p.docs.size).toBe(1);
  });
  it("retry that fails again stays pending (not lost, not duplicated)", async () => {
    const p = mkPersonal(), store = new MemStore(); p.failNext(2);
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry(), legacy: async () => {}, put: p.put, store }).catch(() => {});
    expect(await flushPending({ enabled: true, uid: "alice", store, put: p.put })).toBe(0);
    expect(listPending(store)).toHaveLength(1);
    expect(await flushPending({ enabled: true, uid: "alice", store, put: p.put })).toBe(1);
    expect(p.docs.size).toBe(1);
  });
  it("saving the same date again after a partial failure uses the same id (no duplicate) and the corrected value wins", async () => {
    const p = mkPersonal(), store = new MemStore(); p.failNext();
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry({ weightKg: 80 }), legacy: async () => {}, put: p.put, store }).catch(() => {});
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry({ weightKg: 79.4 }), legacy: async () => {}, put: p.put, store });
    expect(p.docs.size).toBe(1); expect(p.docs.get("legacy_w_w1_alice_2027-02-10")?.weightKg).toBe(79.4);
    expect(listPending(store)).toHaveLength(0);
  });
  it("a stale pending value cannot overwrite a newer one: the latest save replaces the pending entry", async () => {
    const p = mkPersonal(), store = new MemStore(); p.failNext(2);
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry({ weightKg: 80 }), legacy: async () => {}, put: p.put, store, now: () => 1 }).catch(() => {});
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry({ weightKg: 78 }), legacy: async () => {}, put: p.put, store, now: () => 2 }).catch(() => {});
    expect(listPending(store)).toMatchObject([{ weightKg: 78, at: 2 }]);
    await flushPending({ enabled: true, uid: "alice", store, put: p.put });
    expect(p.docs.get("legacy_w_w1_alice_2027-02-10")?.weightKg).toBe(78);
  });
  it("another user's pending value is never sent from this session; different wings/dates use different ids", async () => {
    const p = mkPersonal(), store = new MemStore(); p.failNext(2);
    await saveWeightDual({ enabled: true, wingId: "w1", entry: entry({ userId: "bob" }), legacy: async () => {}, put: p.put, store }).catch(() => {});
    expect(await flushPending({ enabled: true, uid: "alice", store, put: p.put })).toBe(0);
    expect(p.docs.size).toBe(0); expect(listPending(store)).toHaveLength(1);
    expect(personalWeightId("w1", "alice", "2027-02-10")).not.toBe(personalWeightId("w2", "alice", "2027-02-10"));
    expect(personalWeightId("w1", "alice", "2027-02-10")).not.toBe(personalWeightId("w1", "alice", "2027-02-11"));
    expect(personalWeightId("w1", "alice", "2027-02-10")).not.toBe(personalWeightId("w1", "bob", "2027-02-10"));
  });
  it("flush is a no-op with the flag off", async () => {
    const p = mkPersonal(), store = new MemStore(); store.setItem("wp_pending_weight_x", JSON.stringify({ id: "x", uid: "alice", date: "2027-02-10", weightKg: 80, at: 1 }));
    expect(await flushPending({ enabled: false, uid: "alice", store, put: p.put })).toBe(0); expect(p.calls()).toBe(0);
  });
});

describe("history merge", () => {
  const legacyLog = (date: string, kg: number, ms: number, id = `alice_${date}`) => ({ id, userId: "alice", userName: "A", date, weightKg: kg, createdAt: { toMillis: () => ms } as any });
  const personal = (date: string, kg: number, iso: string, id = `legacy_w_w1_alice_${date}`) => ({ id, localDate: date, weightKg: kg, createdAt: iso, updatedAt: iso });
  it("merges both sources, removes duplicate dates, sorts by date, latest write wins", async () => {
    const fromPersonal = await fetchPersonalWeights(async () => ({ items: [personal("2027-02-10", 80, "2027-02-10T08:00:00Z"), personal("2027-02-12", 79, "2027-02-12T08:00:00Z"), personal("2027-02-11", 79.5, "2027-02-11T08:00:00Z")], nextCursor: null }), "alice");
    const legacy = [legacyLog("2027-02-10", 80, Date.parse("2027-02-10T07:00:00Z")), legacyLog("2027-02-09", 81, 5), legacyLog("2027-02-11", 77.7, Date.parse("2027-02-11T09:00:00Z"))];
    const m = mergeWeightLogs([...legacy, ...fromPersonal]);
    expect(m.map((x) => x.date)).toEqual(["2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12"]);
    expect(m.find((x) => x.date === "2027-02-10")?.weightKg).toBe(80);
    expect(m.find((x) => x.date === "2027-02-11")?.weightKg).toBe(77.7); // the later (legacy) write wins
  });
  it("after leaving a wing the legacy list is empty but the personal history is still there", async () => {
    const fromPersonal = await fetchPersonalWeights(async () => ({ items: [personal("2027-02-10", 80, "2027-02-10T08:00:00Z")], nextCursor: null }), "alice");
    expect(mergeWeightLogs([...[], ...fromPersonal]).map((x) => x.weightKg)).toEqual([80]);
  });
  it("follows the cursor across pages and fails loudly (so history is flagged partial) when a page fails", async () => {
    const pages = [{ items: [personal("2027-02-10", 80, "2027-02-10T08:00:00Z")], nextCursor: "c1" }, { items: [personal("2027-02-11", 79, "2027-02-11T08:00:00Z")], nextCursor: null }];
    let i = 0;
    expect(await fetchPersonalWeights(async () => pages[i++], "alice")).toHaveLength(2);
    let j = 0;
    await expect(fetchPersonalWeights(async () => { if (j++ === 1) throw new Error("boom"); return pages[0]; }, "alice")).rejects.toThrow("boom");
  });
  it("personal records carry the owner uid only and no wing or display data", () => {
    const w = toWeightLog(personal("2027-02-10", 80, "2027-02-10T08:00:00Z"), "alice");
    expect(w).toMatchObject({ userId: "alice", userName: "", date: "2027-02-10", weightKg: 80 });
  });
});

import { readFileSync } from "node:fs";
describe("browser-bundle safety", () => {
  it("the flag is read through the literal process.env.NEXT_PUBLIC_ property (the only form Next.js inlines for the browser)", () => {
    const src = readFileSync("lib/utils/personalWeight.ts", "utf8");
    expect(src).toContain("process.env.NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE");
    expect(src).not.toMatch(/=\s*process\.env\s*\)/);
  });
});

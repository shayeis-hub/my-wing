import { describe, it, expect } from "vitest";
import { mergeWeightLogs } from "@/lib/utils/weightHistory";

const L = (date: string, weightKg: number, t = 0, id = date) => ({ id, userId: "u", userName: "x", date, weightKg, createdAt: { toMillis: () => t } }) as any;
describe("B-2 weight history merges across wings", () => {
  it("combines entries from several wings in date order, nothing lost", () => {
    const r = mergeWeightLogs([L("2026-12-03", 79, 3), L("2026-12-01", 81, 1), L("2026-12-02", 80, 2)]);
    expect(r.map((x) => x.weightKg)).toEqual([81, 80, 79]);
  });
  it("same date in two wings -> exactly one entry, the most recently written", () => {
    const r = mergeWeightLogs([L("2026-12-01", 81, 10), L("2026-12-01", 80.5, 20, "b")]);
    expect(r).toHaveLength(1);
    expect(r[0].weightKg).toBe(80.5);
  });
  it("empty input and missing timestamps are safe", () => {
    expect(mergeWeightLogs([])).toEqual([]);
    expect(mergeWeightLogs([{ id: "a", userId: "u", userName: "x", date: "2026-12-01", weightKg: 70 } as any])).toHaveLength(1);
  });
});

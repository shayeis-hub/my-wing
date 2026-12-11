import { describe, it, expect } from "vitest";
import { mergeWeightLogs } from "@/lib/utils/weightHistory";

const L = (date: string, weightKg: number, t: number | null, id: string) => ({ id, userId: "u", userName: "x", date, weightKg, ...(t === null ? {} : { createdAt: { toMillis: () => t } }) }) as any;
describe("B-2 weight history merge", () => {
  it("orders by date, nothing lost across wings", () => {
    expect(mergeWeightLogs([L("2026-12-03", 79, 3, "c"), L("2026-12-01", 81, 1, "a"), L("2026-12-02", 80, 2, "b")]).map((x) => x.weightKg)).toEqual([81, 80, 79]);
  });
  it("same date: latest write wins", () => {
    const r = mergeWeightLogs([L("2026-12-01", 81, 10, "a"), L("2026-12-01", 80.5, 20, "b")]);
    expect(r).toHaveLength(1); expect(r[0].weightKg).toBe(80.5);
  });
  it("deterministic regardless of input order, including missing and equal timestamps", () => {
    const rows = [L("2026-12-01", 81, null, "w1_u"), L("2026-12-01", 80, null, "w2_u"), L("2026-12-01", 79, 5, "w3_u"), L("2026-12-02", 70, 5, "x"), L("2026-12-02", 71, 5, "y")];
    const a = mergeWeightLogs(rows); const b = mergeWeightLogs([...rows].reverse());
    expect(a).toEqual(b);
    expect(a[0].weightKg).toBe(79); expect(a[1].id).toBe("y");
  });
  it("does not mutate or drop source records", () => {
    const rows = [L("2026-12-01", 81, 1, "a"), L("2026-12-01", 80, 2, "b")]; const copy = JSON.stringify(rows);
    mergeWeightLogs(rows); expect(JSON.stringify(rows)).toBe(copy); expect(rows).toHaveLength(2);
  });
  it("empty is safe", () => expect(mergeWeightLogs([])).toEqual([]));
});

import type { WeightLog } from "@/types";

const ms = (l: WeightLog) => {
  const c = (l as unknown as { createdAt?: { toMillis?: () => number } }).createdAt;
  return c?.toMillis ? c.toMillis() : 0;
};

/**
 * One entry per date across wings. Deterministic: the most recently written wins; ties (and missing
 * timestamps) break on the document id, then weight, so the result never depends on input order.
 * Pure: never mutates or deletes the source records.
 */
export function mergeWeightLogs(all: WeightLog[]): WeightLog[] {
  const better = (a: WeightLog, b: WeightLog) => {
    if (ms(a) !== ms(b)) return ms(a) > ms(b);
    if (a.id !== b.id) return a.id > b.id;
    return a.weightKg >= b.weightKg;
  };
  const byDate = new Map<string, WeightLog>();
  for (const l of all) {
    const cur = byDate.get(l.date);
    if (!cur || better(l, cur)) byDate.set(l.date, l);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export type OwnWeightHistory = { logs: WeightLog[]; partial: boolean; queries: number; docsRead: number };

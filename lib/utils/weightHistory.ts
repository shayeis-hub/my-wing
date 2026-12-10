import type { WeightLog } from "@/types";

/** One entry per date across wings; the most recently written wins. Sorted ascending by date. */
export function mergeWeightLogs(all: WeightLog[]): WeightLog[] {
  const ms = (l: WeightLog) => {
    const c = (l as unknown as { createdAt?: { toMillis?: () => number } }).createdAt;
    return c?.toMillis ? c.toMillis() : 0;
  };
  const byDate = new Map<string, WeightLog>();
  for (const l of all) {
    const cur = byDate.get(l.date);
    if (!cur || ms(l) >= ms(cur)) byDate.set(l.date, l);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

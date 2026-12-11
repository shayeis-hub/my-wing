/**
 * Legacy (wing-scoped) -> personal tracking migration PLAN. Pure functions only: nothing here reads or
 * writes Firestore, and it has NOT been run against any real data. Properties (tested, MIG-01..03):
 *  - deterministic target ids, so running it twice yields the same documents (idempotent);
 *  - legacy documents are never modified or deleted (additive; rollback = delete by marker);
 *  - a legacy record without a trustworthy owner is quarantined, never attributed;
 *  - the weight inside a legacy check-in becomes a PRIVATE weight record, never a check-in field.
 */
export type LegacyDoc = { kind: "meal" | "checkin" | "weight"; wingId: string; id: string; data: Record<string, any> };
export type Write = { path: string; data: Record<string, any>; migratedFrom: { wingId: string; id: string; kind: string } };
export type Quarantined = { wingId: string; id: string; kind: string; reason: "missing_uid" | "unknown_uid" | "uid_mismatch" | "bad_shape" };

const tsToIso = (t: any): string | null => {
  const ms = typeof t?.toMillis === "function" ? t.toMillis() : typeof t?._seconds === "number" ? t._seconds * 1000 : typeof t === "string" ? Date.parse(t) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function planMigration(docs: LegacyDoc[], knownUids: Set<string>): { writes: Write[]; quarantine: Quarantined[] } {
  const writes = new Map<string, Write>();
  const quarantine: Quarantined[] = [];
  const q = (d: LegacyDoc, reason: Quarantined["reason"]) => quarantine.push({ wingId: d.wingId, id: d.id, kind: d.kind, reason });
  for (const d of docs) {
    const uid = d.data.userId;
    if (typeof uid !== "string" || !uid) { q(d, "missing_uid"); continue; }
    if (!knownUids.has(uid)) { q(d, "unknown_uid"); continue; }
    if (d.kind === "checkin" && typeof d.data.date === "string" && !d.id.startsWith(`${uid}_`)) { q(d, "uid_mismatch"); continue; }
    const from = { wingId: d.wingId, id: d.id, kind: d.kind };
    const put = (path: string, data: Record<string, any>) => writes.set(path, { path, data: { ...data, migratedFrom: from }, migratedFrom: from });
    if (d.kind === "meal") {
      const a = d.data.analysis ?? {};
      const created = tsToIso(d.data.createdAt);
      const date = DATE.test(d.data.mealDate ?? "") ? d.data.mealDate : created?.slice(0, 10);
      if (!date || typeof a.description !== "string" || !a.description || typeof a.calories !== "number" || !["breakfast", "lunch", "dinner", "snack"].includes(d.data.mealType)) { q(d, "bad_shape"); continue; }
      const own = typeof d.data.imagePath === "string" && d.data.imagePath.startsWith(`meals/${uid}/`);
      put(`users/${uid}/trackMeals/legacy_${d.wingId}_${d.id}`, {
        mealType: d.data.mealType, mealDate: date, ...(d.data.mealTime ? { mealTime: d.data.mealTime } : {}), description: a.description.slice(0, 300), calories: a.calories,
        ...(typeof a.protein === "number" ? { protein: a.protein } : {}), ...(typeof a.carbs === "number" ? { carbs: a.carbs } : {}), ...(typeof a.fat === "number" ? { fat: a.fat } : {}), ...(typeof a.fiber === "number" ? { fiber: a.fiber } : {}),
        ...(typeof a.healthScore === "number" ? { healthScore: a.healthScore } : {}), ...(d.data.notes ? { notes: String(d.data.notes).slice(0, 500) } : {}), ...(own ? { mediaPath: d.data.imagePath } : {}),
        occurredAt: created ?? `${date}T12:00:00.000Z`, revision: 1, createdAt: created ?? `${date}T12:00:00.000Z`, updatedAt: created ?? `${date}T12:00:00.000Z`,
      });
    } else if (d.kind === "weight") {
      const kg = d.data.weightKg, date = d.data.date;
      if (typeof kg !== "number" || !DATE.test(date ?? "")) { q(d, "bad_shape"); continue; }
      put(`users/${uid}/trackWeights/legacy_w_${d.wingId}_${d.id}`, { localDate: date, weightKg: kg, occurredAt: tsToIso(d.data.createdAt) ?? `${date}T12:00:00.000Z`, createdAt: tsToIso(d.data.createdAt) ?? `${date}T12:00:00.000Z` });
    } else {
      const date = d.data.date;
      if (!DATE.test(date ?? "")) { q(d, "bad_shape"); continue; }
      const c: Record<string, any> = { localDate: date, revision: 1, createdAt: tsToIso(d.data.createdAt) ?? `${date}T12:00:00.000Z`, updatedAt: tsToIso(d.data.createdAt) ?? `${date}T12:00:00.000Z` };
      for (const k of ["mood", "waterGlasses", "vegetablesServings"]) if (typeof d.data[k] === "number") c[k] = d.data[k];
      if (typeof d.data.notes === "string" && d.data.notes) c.notes = d.data.notes.slice(0, 500);
      // The same day in several wings: the later document wins deterministically (by createdAt, then id).
      const path = `users/${uid}/trackCheckins/${date}`;
      const prev = writes.get(path);
      if (!prev || `${c.createdAt}|${d.id}` > `${prev.data.createdAt}|${prev.migratedFrom.id}`) put(path, c);
      if (typeof d.data.weightKg === "number") put(`users/${uid}/trackWeights/legacy_c_${d.wingId}_${d.id}`, { localDate: date, weightKg: d.data.weightKg, occurredAt: c.createdAt, createdAt: c.createdAt });
    }
  }
  return { writes: [...writes.values()].sort((a, b) => a.path.localeCompare(b.path)), quarantine };
}

/** Integrity check: every legacy document is accounted for (written or quarantined). Check-ins may fold into one record, so compare per source id. */
export function verifyAccounting(docs: LegacyDoc[], plan: { writes: Write[]; quarantine: Quarantined[] }) {
  const accounted = new Set<string>([...plan.writes.map((w) => `${w.migratedFrom.kind}:${w.migratedFrom.wingId}:${w.migratedFrom.id}`), ...plan.quarantine.map((x) => `${x.kind}:${x.wingId}:${x.id}`)]);
  const foldedCheckins = docs.filter((d) => d.kind === "checkin" && !accounted.has(`checkin:${d.wingId}:${d.id}`) && accounted.has(`weight:${d.wingId}:${d.id}`)).length;
  const missing = docs.filter((d) => !accounted.has(`${d.kind}:${d.wingId}:${d.id}`)).map((d) => `${d.kind}:${d.wingId}:${d.id}`);
  return { ok: missing.length === 0, missing, legacy: docs.length, written: plan.writes.length, quarantined: plan.quarantine.length, foldedCheckins };
}

/** Rollback = remove ONLY documents carrying the migration marker; natively created documents are never touched. */
export const rollbackTargets = (existing: Map<string, any>): string[] => [...existing.entries()].filter(([, v]) => v?.migratedFrom).map(([p]) => p);

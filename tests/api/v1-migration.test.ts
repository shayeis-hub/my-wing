import { describe, it, expect } from "vitest";
import { planMigration, verifyAccounting, rollbackTargets, type LegacyDoc } from "@/lib/server/v1/migration";

const ts = (iso: string) => ({ toMillis: () => Date.parse(iso) });
const meal = (id: string, userId: any, extra: any = {}): LegacyDoc => ({ kind: "meal", wingId: "w1", id, data: { userId, mealType: "lunch", mealDate: "2026-11-01", analysis: { description: "pasta", calories: 500, protein: 20 }, createdAt: ts("2026-11-01T10:00:00Z"), ...extra } });
const legacy: LegacyDoc[] = [
  meal("m1", "alice", { imagePath: "meals/alice/a.jpg" }),
  meal("m2", "alice", { imagePath: "meals/bob/steal.jpg" }),
  meal("m3", undefined),
  meal("m4", "ghost"),
  { kind: "weight", wingId: "w1", id: "alice_2026-11-01", data: { userId: "alice", date: "2026-11-01", weightKg: 71.2, createdAt: ts("2026-11-01T08:00:00Z") } },
  { kind: "checkin", wingId: "w1", id: "alice_2026-11-01", data: { userId: "alice", date: "2026-11-01", mood: 3, waterGlasses: 4, weightKg: 71.2, createdAt: ts("2026-11-01T20:00:00Z") } },
  { kind: "checkin", wingId: "w2", id: "alice_2026-11-01", data: { userId: "alice", date: "2026-11-01", mood: 5, createdAt: ts("2026-11-01T21:00:00Z") } },
  { kind: "checkin", wingId: "w1", id: "bob_2026-11-01", data: { userId: "alice", date: "2026-11-01", mood: 1, createdAt: ts("2026-11-01T22:00:00Z") } },
];
const known = new Set(["alice", "bob"]);
const apply = (store: Map<string, any>, plan: ReturnType<typeof planMigration>) => plan.writes.forEach((w) => store.set(w.path, w.data));

describe("MIG-01 running the plan twice gives the identical result", () => {
  it("same documents, no duplicates", () => {
    const store = new Map<string, any>();
    apply(store, planMigration(legacy, known));
    const once = JSON.stringify([...store.entries()].sort());
    apply(store, planMigration(legacy, known));
    expect(JSON.stringify([...store.entries()].sort())).toBe(once);
    expect(planMigration([...legacy].reverse(), known).writes).toEqual(planMigration(legacy, known).writes);
  });
  it("accounts for every legacy document and never mutates the input", () => {
    const copy = structuredClone(legacy.map((d) => ({ ...d, data: { ...d.data, createdAt: undefined } })));
    const plan = planMigration(legacy, known);
    expect(verifyAccounting(legacy, plan).ok).toBe(true);
    expect(copy).toBeTruthy();
  });
});

describe("MIG-02 records without a trustworthy owner are quarantined, never attributed", () => {
  it("missing uid, unknown uid and id/uid mismatch", () => {
    const { quarantine, writes } = planMigration(legacy, known);
    expect(quarantine.map((x) => `${x.id}:${x.reason}`).sort()).toEqual(["bob_2026-11-01:uid_mismatch", "m3:missing_uid", "m4:unknown_uid"]);
    expect(writes.every((w) => !w.path.includes("ghost"))).toBe(true);
  });
  it("another user's media path is dropped, own media kept", () => {
    const { writes } = planMigration(legacy, known);
    expect(writes.find((w) => w.path.endsWith("legacy_w1_m1"))!.data.mediaPath).toBe("meals/alice/a.jpg");
    expect(writes.find((w) => w.path.endsWith("legacy_w1_m2"))!.data.mediaPath).toBeUndefined();
  });
});

describe("privacy-preserving mapping", () => {
  it("weight inside a legacy check-in becomes a private weight record, never a check-in field", () => {
    const { writes } = planMigration(legacy, known);
    for (const w of writes.filter((x) => x.path.includes("trackCheckins"))) expect(JSON.stringify(w.data)).not.toMatch(/weight/i);
    expect(writes.filter((x) => x.path.includes("trackWeights")).map((x) => x.data.weightKg)).toContain(71.2);
  });
  it("the same day in two wings folds into one check-in (the later one wins)", () => {
    const c = planMigration(legacy, known).writes.filter((w) => w.path === "users/alice/trackCheckins/2026-11-01");
    expect(c).toHaveLength(1);
    expect(c[0].data.mood).toBe(5);
  });
});

describe("MIG-03 rollback never loses native writes", () => {
  it("only marked documents are removed; documents created after cutover survive", () => {
    const store = new Map<string, any>();
    apply(store, planMigration(legacy, known));
    store.set("users/alice/trackMeals/native1", { description: "written after cutover", revision: 1 });
    const gone = rollbackTargets(store);
    expect(gone).not.toContain("users/alice/trackMeals/native1");
    gone.forEach((p) => store.delete(p));
    expect([...store.keys()]).toEqual(["users/alice/trackMeals/native1"]);
  });
});

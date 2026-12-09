import { describe, it, expect, beforeAll, vi } from "vitest";
import * as realAdmin from "firebase-admin";

let db: FirebaseFirestore.Firestore;
vi.mock("@/lib/firebase/admin", () => ({
  getAdminApp: () => {},
  admin: { get firestore() { const f: any = () => db; f.FieldValue = realAdmin.firestore.FieldValue; return f; } },
}));
import { reserveUsage, releaseUsage, makeRefund, REFUNDS_PER_HOUR } from "@/lib/server/limits";

beforeAll(() => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  db = realAdmin.initializeApp({ projectId: "demo-wingpact-test" }, "refund").firestore();
});
const used = async (u: string, d: string) => ((await db.doc(`users/${u}/dailyUsage/${d}`).get()).data()?.closeDay as number | undefined) ?? 0;

describe("quota refund after internal/provider failure (emulator)", () => {
  it("refunds a failed attempt exactly once, even if called twice or concurrently", async () => {
    expect(await reserveUsage("r1", "2026-12-09", "closeDay", 1, 3)).toBe(true);
    expect(await used("r1", "2026-12-09")).toBe(1);
    const refund = makeRefund("r1", "2026-12-09", "closeDay", 1);
    const results = await Promise.all([refund(), refund(), refund()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await used("r1", "2026-12-09")).toBe(0);
  });
  it("a duplicated raw release can never push the counter below zero", async () => {
    await reserveUsage("r2", "2026-12-09", "closeDay", 1, 3);
    await Promise.all([releaseUsage("r2", "2026-12-09", "closeDay", 1), releaseUsage("r2", "2026-12-09", "closeDay", 1)]);
    expect(await used("r2", "2026-12-09")).toBe(0);
  });
  it("only a successful reservation can be refunded; the limit still applies", async () => {
    for (let i = 0; i < 3; i++) expect(await reserveUsage("r3", "2026-12-09", "closeDay", 1, 3)).toBe(true);
    expect(await reserveUsage("r3", "2026-12-09", "closeDay", 1, 3)).toBe(false);
    expect(await used("r3", "2026-12-09")).toBe(3);
  });
  it("repeated failures keep consuming quota once the hourly refund budget is spent", async () => {
    const u = "r4";
    let refunded = 0;
    for (let i = 0; i < REFUNDS_PER_HOUR + 5; i++) {
      expect(await reserveUsage(u, "2026-12-09", "closeDay", 1, 100)).toBe(true);
      if (await makeRefund(u, "2026-12-09", "closeDay", 1)()) refunded++;
    }
    expect(refunded).toBe(REFUNDS_PER_HOUR);
    expect(await used(u, "2026-12-09")).toBe(5);
  });
  it("refunds are per user", async () => {
    await reserveUsage("r5", "2026-12-09", "closeDay", 1, 3);
    expect(await makeRefund("r5", "2026-12-09", "closeDay", 1)()).toBe(true);
  });
});

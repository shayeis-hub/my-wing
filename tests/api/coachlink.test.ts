import { describe, it, expect, vi, beforeEach } from "vitest";
const db: Record<string, any> = {}; let wingsQuery: boolean;
vi.mock("@/lib/firebase/admin", () => ({
  getAdminApp: () => {},
  admin: { firestore: () => ({
    doc: (p: string) => ({ get: async () => ({ exists: p in db, data: () => db[p] }) }),
    collection: () => ({ where: () => ({ where: () => ({ limit: () => ({ get: async () => ({ empty: !wingsQuery }) }) }) }) }),
  }), storage: () => ({ bucket: () => ({}) }) },
}));
import { coachHasClient } from "@/lib/server/coachMenu";
beforeEach(() => { wingsQuery = true; for (const k in db) delete db[k]; delete process.env.COACH_LINK_LEGACY; });

describe("coach-client link (S-02 hardening)", () => {
  it("legit link (wing + coachAccess naming the coach): yes", async () => {
    db["users/c1"] = { coachAccess: { coachId: "coach", wingId: "w", active: true } };
    expect(await coachHasClient("coach", "c1")).toBe(true);
  });
  it("forged wing membership without coachAccess: no", async () => {
    db["users/victim"] = { displayName: "v" };
    expect(await coachHasClient("coach", "victim")).toBe(false);
  });
  it("coachAccess naming another coach / inactive: no", async () => {
    db["users/a"] = { coachAccess: { coachId: "other", active: true } };
    db["users/b"] = { coachAccess: { coachId: "coach", active: false } };
    expect(await coachHasClient("coach", "a")).toBe(false);
    expect(await coachHasClient("coach", "b")).toBe(false);
  });
  it("not in any of the coach's wings: no; self: no", async () => {
    wingsQuery = false; db["users/c1"] = { coachAccess: { coachId: "coach", active: true } };
    expect(await coachHasClient("coach", "c1")).toBe(false);
    expect(await coachHasClient("coach", "coach")).toBe(false);
  });
  it("emergency legacy switch restores wing-only check", async () => {
    process.env.COACH_LINK_LEGACY = "1"; db["users/victim"] = {};
    expect(await coachHasClient("coach", "victim")).toBe(true);
  });
});

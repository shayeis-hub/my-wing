import { describe, it, expect } from "vitest";
import { coachAccessAuthorizes as ok } from "@/lib/server/coachLink";

const C = "coach";
describe("coachAccessAuthorizes: every record state x legacy switch", () => {
  for (const legacy of [false, true]) {
    const L = legacy ? "legacy ON" : "legacy OFF";
    it(`${L}: valid active record naming this coach -> allow`, () => {
      expect(ok({ coachId: C, active: true }, C, legacy)).toBe(true);
      expect(ok({ coachId: C }, C, legacy)).toBe(true);
    });
    it(`${L}: explicit revocation -> deny (always wins)`, () => {
      expect(ok({ coachId: C, active: false }, C, legacy)).toBe(false);
    });
    it(`${L}: record naming another coach -> deny (even if active)`, () => {
      expect(ok({ coachId: "other", active: true }, C, legacy)).toBe(false);
      expect(ok({ coachId: "other", active: false }, C, legacy)).toBe(false);
    });
    it(`${L}: corrupt record is not a missing record -> deny`, () => {
      for (const bad of ["x", 5, true, [], {}, { coachId: 7, active: true }, { coachId: "", active: true }, { coachId: C, active: "yes" }, { coachId: C, active: 0 }]) {
        expect(ok(bad, C, legacy), JSON.stringify(bad)).toBe(false);
      }
    });
    it(`${L}: missing record -> allow only with the legacy fallback`, () => {
      expect(ok(undefined, C, legacy)).toBe(legacy);
      expect(ok(null, C, legacy)).toBe(legacy);
    });
  }
});

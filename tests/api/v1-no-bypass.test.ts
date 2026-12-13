import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = [...walk("app/api/v1"), ...walk("lib/server/v1")].filter((f) => /\.(ts|tsx)$/.test(f));

describe("personal tracking cannot be used to bypass commercial limits or paid AI", () => {
  it("no /api/v1 or v1 library file reaches an AI provider or the AI quota counters", () => {
    expect(files.length).toBeGreaterThan(8);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      // Club coaching has its own provider boundary and its own counter (field "clubCoachAi", covered in v1-coaching.test.ts);
      // it is still barred from the meal-analysis AI code and the paid SDK like every other v1 file.
      const coaching = /\/coaching/.test(f.replace(/\\/g, "/"));
      expect(src, f).not.toMatch(coaching ? /lib\/ai\/|anthropic|analyzeMeal|generatePersonalDaySummary/i : /lib\/ai\/|anthropic|claude|analyzeMeal|generatePersonalDaySummary|reserveUsage|releaseUsage|makeRefund|dailyUsage/i);
    }
  });
  it("it does not grant or read entitlements either: ownership of data is not an entitlement", () => {
    for (const f of files.filter((x) => x.includes("tracking") || x.includes("store") || x.includes("meals") || x.includes("weights") || x.includes("checkins") || x.includes("activity") || x.includes("feed"))) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/entitlement|isPremium|subscription|coachAccess|bookAccess/i);
    }
  });
  it("AI meal analysis stays gated where it always was (the existing route still reserves quota)", () => {
    const src = readFileSync("app/api/ai/analyze-meal/route.ts", "utf8");
    expect(src).toMatch(/reserveUsage/);
    expect(src).toMatch(/getUidFromRequest|verifyIdToken/);
  });
  it("every write route is rate limited or idempotent-bounded (meal 120/h, weight 60/h, photo 10/h, prefs 30/min); check-in and activity are one document per day/source", () => {
    const need: Record<string, RegExp> = { "app/api/v1/me/meals/route.ts": /allowRate/, "app/api/v1/me/weights/route.ts": /allowRate/, "app/api/v1/me/photo/route.ts": /allowRate/, "app/api/v1/me/preferences/route.ts": /allowRate/ };
    for (const [f, re] of Object.entries(need)) expect(readFileSync(f, "utf8"), f).toMatch(re);
    expect(readFileSync("app/api/v1/me/checkins/route.ts", "utf8")).toMatch(/doc\(localDate\)/);
    expect(readFileSync("app/api/v1/me/activity/route.ts", "utf8")).toMatch(/\$\{p\.data\.localDate\}_\$\{p\.data\.source\}/);
  });
});

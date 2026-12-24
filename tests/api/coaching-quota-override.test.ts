import { describe, expect, it } from "vitest";
import { dailyLimit } from "@/lib/server/ai/gateway";

describe("temporary QA daily quota", () => {
  const env = { AI_QUOTA_COACH_TEST: "qa1:100", VERCEL_ENV: "preview" };
  it("raises the limit for that account only", () => {
    expect([dailyLimit("qa1", env), dailyLimit("other", env), dailyLimit("qa", env)]).toEqual([100, 20, 20]);
  });
  it("is ignored in Production, when unset and when malformed", () => {
    expect(dailyLimit("qa1", { ...env, VERCEL_ENV: "production" })).toBe(20);
    expect(dailyLimit("qa1", { VERCEL_ENV: "preview" })).toBe(20);
    expect(dailyLimit("qa1", { AI_QUOTA_COACH_TEST: "qa1:abc" })).toBe(20);
  });
});

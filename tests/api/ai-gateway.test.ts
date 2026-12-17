import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st = { fs: makeFs() };
vi.mock("@/lib/firebase/admin", () => ({ admin: { firestore: () => st.fs.firestore() }, getAdminApp: () => {} }));

const gw = () => import("@/lib/server/ai/gateway");
const local = { name: "local" };
const hosted = { name: "anthropic" };

beforeEach(() => { st.fs = makeFs(); vi.restoreAllMocks(); });

describe("aiLimits and isKilled", () => {
  it("uses the approved defaults and accepts env overrides", async () => {
    const { aiLimits, isKilled } = await gw();
    expect(aiLimits({})).toEqual({ day: 20, month: 300, budgetUsd: 20 });
    expect(aiLimits({ AI_QUOTA_COACH_PER_DAY: "5", AI_QUOTA_COACH_PER_MONTH: "50", AI_MONTHLY_BUDGET_USD: "7.5" })).toEqual({ day: 5, month: 50, budgetUsd: 7.5 });
    expect(aiLimits({ AI_QUOTA_COACH_PER_DAY: "abc", AI_MONTHLY_BUDGET_USD: "-3" })).toMatchObject({ day: 20, budgetUsd: 20 });
    expect(isKilled({})).toBe(false);
    expect(isKilled({ AI_KILL_SWITCH: "true" })).toBe(true);
    expect(isKilled({ AI_KILL_SWITCH: "1" })).toBe(true);
    expect(isKilled({ AI_KILL_SWITCH: "0" })).toBe(false);
  });

  it("builds the month key in Israel time", async () => {
    const { monthKey } = await gw();
    expect(monthKey(new Date("2026-12-31T22:30:00Z"))).toBe("2027-01");
    expect(monthKey(new Date("2026-12-17T10:00:00Z"))).toBe("2026-12");
  });
});

describe("monthly quota", () => {
  it("reserves up to the limit, refuses beyond it, and gives one back without going below zero", async () => {
    const { reserveMonthly, releaseMonthly } = await gw();
    expect(await reserveMonthly("u1", "2026-12", 2)).toBe(true);
    expect(await reserveMonthly("u1", "2026-12", 2)).toBe(true);
    expect(await reserveMonthly("u1", "2026-12", 2)).toBe(false);
    await releaseMonthly("u1", "2026-12");
    expect(await reserveMonthly("u1", "2026-12", 2)).toBe(true);
    await releaseMonthly("u2", "2026-12");
    expect(st.fs.data.get("users/u2/aiMonthly/2026-12")).toBeUndefined();
    expect(await reserveMonthly("u1", "2027-01", 2)).toBe(true);
  });
});

describe("budget and provider choice", () => {
  const at = new Date("2026-12-17T10:00:00Z");

  it("records spend, warns once at 80 percent, and reports the cap as exceeded", async () => {
    const { recordSpend, budgetExceeded } = await gw();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { AI_MONTHLY_BUDGET_USD: "10" };
    await recordSpend(7, env, at);
    expect(warn).not.toHaveBeenCalled();
    await recordSpend(1.5, env, at);
    await recordSpend(0.5, env, at);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await budgetExceeded(env, at)).toBe(false);
    await recordSpend(1, env, at);
    expect(await budgetExceeded(env, at)).toBe(true);
    expect(await budgetExceeded(env, new Date("2027-01-02T10:00:00Z"))).toBe(false);
  });

  it("ignores zero or negative spend", async () => {
    const { recordSpend } = await gw();
    await recordSpend(0, {}, at);
    await recordSpend(-1, {}, at);
    expect(st.fs.data.get("aiUsage/2026-12")).toBeUndefined();
  });

  it("falls back to the local provider when the kill switch is on or the budget is used up, never for the local one", async () => {
    const { pickProvider, recordSpend } = await gw();
    expect(await pickProvider(hosted, local, {})).toEqual({ provider: hosted, degraded: null });
    expect(await pickProvider(hosted, local, { AI_KILL_SWITCH: "1" })).toEqual({ provider: local, degraded: "killed" });
    await recordSpend(5, { AI_MONTHLY_BUDGET_USD: "5" });
    expect(await pickProvider(hosted, local, { AI_MONTHLY_BUDGET_USD: "5" })).toEqual({ provider: local, degraded: "budget" });
    expect(await pickProvider(local, local, { AI_KILL_SWITCH: "1" })).toEqual({ provider: local, degraded: null });
  });
});

import { describe, it, expect, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { middleware, clubPathAllowed, config } from "@/middleware";

const req = (path: string, host = "club-api.example.test") => new NextRequest("https://" + host + path, { headers: { host } });
afterEach(() => { delete process.env.CLUB_API_ONLY; });

describe("club API-only mode", () => {
  it("serves only /api/v1 and answers 404 JSON (noindex) for everything else", async () => {
    process.env.CLUB_API_ONLY = "1";
    for (const p of ["/", "/dashboard", "/he", "/api/cron/nudge", "/api/cron/coach-digest", "/api/wing/create", "/api/coach/menu", "/api/v10/x", "/api/v1x", "/onehabit", "/.well-known/x"]) {
      const r = middleware(req(p));
      expect(r.status, p).toBe(404);
      expect(r.headers.get("x-robots-tag")).toContain("noindex");
      expect(await r.json()).toEqual({ code: "not_found", message: "Not found" });
    }
  });
  it("lets /api/v1 through, with noindex", () => {
    process.env.CLUB_API_ONLY = "1";
    for (const p of ["/api/v1/me", "/api/v1/admin/memberships/abc", "/api/v1/content"]) {
      const r = middleware(req(p));
      expect(r.status, p).toBe(200);
      expect(r.headers.get("x-robots-tag")).toContain("noindex");
    }
  });
  it("is off unless CLUB_API_ONLY is exactly 1, so Wingpact is unaffected", () => {
    for (const v of [undefined, "", "0", "true", "yes"]) {
      if (v === undefined) delete process.env.CLUB_API_ONLY; else process.env.CLUB_API_ONLY = v;
      expect(middleware(req("/dashboard")).status).toBe(200);
      expect(middleware(req("/api/cron/nudge")).headers.get("x-robots-tag")).toBeNull();
    }
  });
  it("keeps the onehabit rewrite when the mode is off", () => {
    const r = middleware(req("/", "onehabit.wingpact.app"));
    expect(r.headers.get("x-middleware-rewrite")).toMatch(/onehabit/);
  });
  it("path rule is exact", () => {
    expect(clubPathAllowed("/api/v1")).toBe(true);
    expect(clubPathAllowed("/api/v1/x")).toBe(true);
    expect(clubPathAllowed("/api/v10")).toBe(false);
    expect(clubPathAllowed("/api/v1evil/x")).toBe(false);
    expect(clubPathAllowed("//api/v1/x")).toBe(false);
  });
  it("the matcher covers all request paths but not Next's static assets", () => {
    expect(config.matcher[0]).toContain("_next/static");
  });
});

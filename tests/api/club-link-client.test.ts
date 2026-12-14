import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { linkMessage } from "@/lib/club/linkMessage";

describe("club link client (3c)", () => {
  it("message is unisex Hebrew and plain English, name capped", () => {
    expect(linkMessage("he", "כנף צפון")).toBe('התחברת לכנף "כנף צפון"');
    expect(linkMessage("en", "North")).toBe('You joined the wing "North"');
    expect(linkMessage("he", "x".repeat(200)).length).toBeLessThan(100);
  });
  it("is mounted once in the app layout and only ever calls the server link route with the user's own token", () => {
    const layout = readFileSync("app/(app)/layout.tsx", "utf8"), src = readFileSync("components/club/ClubLinkSync.tsx", "utf8");
    expect(layout.match(/<ClubLinkSync \/>/g)?.length).toBe(1);
    expect(src).toContain('"/api/club/link"'); expect(src).toContain("getIdToken()");
    expect(src).not.toMatch(/body\s*:/); // no request body: the server reads the e-mail from the token
  });
});

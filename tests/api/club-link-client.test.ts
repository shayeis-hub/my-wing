import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { linkMessage } from "@/lib/club/linkMessage";
import { allowedBase } from "@/lib/server/clubLinkClient";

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
    // the only request body is the one-time e-mail proof; the server reads the e-mail from the token, never from the body
    expect(src.match(/body\s*:/g)?.length).toBe(1); expect(src).toContain("body: JSON.stringify({ proof })"); expect(src).not.toMatch(/JSON\.stringify\([^)]*email/i);
  });
  it("outbound base URL: https always, http only for a local address and never in production", () => {
    delete process.env.VERCEL_ENV;
    expect(allowedBase("https://club.example")).toBe(true);
    expect(allowedBase("http://127.0.0.1:3101")).toBe(true); expect(allowedBase("http://localhost:3101")).toBe(true);
    expect(allowedBase("http://club.example")).toBe(false); expect(allowedBase("http://127.0.0.1.evil.com")).toBe(false);
    process.env.VERCEL_ENV = "production"; expect(allowedBase("http://127.0.0.1:3101")).toBe(false); delete process.env.VERCEL_ENV;
  });
});

import { clearProof, proofFromSearch, readProof, storeProof, withoutProof } from "@/lib/club/proofStore";

describe("club e-mail proof, client side", () => {
  const T = "Ab1_-".repeat(8) + "xyz"; // 43 chars
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };
  it("reads only a well-formed token from the address", () => {
    expect(T).toHaveLength(43);
    expect(proofFromSearch(`?club=${T}`)).toBe(T);
    expect(proofFromSearch(`?x=1&club=${T}`)).toBe(T);
    expect(proofFromSearch("?club=short")).toBeNull();
    expect(proofFromSearch(`?club=${T}!`)).toBeNull();
    expect(proofFromSearch("")).toBeNull();
  });
  it("stores, reads and clears; ignores a corrupted stored value", () => {
    const s = mem();
    expect(readProof(s)).toBeNull();
    storeProof(s, T); expect(readProof(s)).toBe(T);
    clearProof(s); expect(readProof(s)).toBeNull();
    s.setItem("clubProof", "garbage"); expect(readProof(s)).toBeNull();
  });
  it("never throws when storage is unavailable", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    expect(() => { storeProof(bad, T); clearProof(bad); }).not.toThrow();
    expect(readProof(bad)).toBeNull();
  });
  it("removes only the club parameter from the query string", () => {
    expect(withoutProof(`?club=${T}`)).toBe("");
    expect(withoutProof(`?redirect=%2Fdashboard&club=${T}`)).toBe("?redirect=%2Fdashboard");
    expect(withoutProof("?a=1")).toBe("?a=1");
  });
});

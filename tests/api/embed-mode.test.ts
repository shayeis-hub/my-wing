import { describe, it, expect } from "vitest";
import { isEmbedded } from "@/lib/embed";

const store = (v: string | null) => ({ getItem: () => v });
describe("isEmbedded", () => {
  it("EMM-01 not embedded: top window, no flag", () => {
    const w: any = {}; w.self = w; w.top = w; w.sessionStorage = store(null);
    expect(isEmbedded(w)).toBe(false);
  });
  it("EMM-02 framed by another page", () => {
    expect(isEmbedded({ self: {}, top: {}, sessionStorage: store(null) })).toBe(true);
  });
  it("EMM-03 started through the embed page (flag)", () => {
    const w: any = {}; w.self = w; w.top = w; w.sessionStorage = store("1");
    expect(isEmbedded(w)).toBe(true);
  });
  it("EMM-04 cross-origin top access that throws means framed; server is false", () => {
    const w: any = { self: {}, sessionStorage: store(null) }; Object.defineProperty(w, "top", { get() { throw new Error("blocked"); } });
    expect(isEmbedded(w)).toBe(true);
    expect(isEmbedded(undefined)).toBe(false);
  });
});

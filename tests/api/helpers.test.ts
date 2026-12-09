import { describe, it, expect } from "vitest";
import { allowedStorageImageUrl } from "@/lib/server/imageUrl";
import { mergeLimits, DEFAULT_LIMITS } from "@/lib/server/limits";

const B = "my-bucket.appspot.com";
const ok = `https://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Falice%2Fa.jpg?alt=media&token=t`;

describe("S-10 allowedStorageImageUrl", () => {
  it("accepts the caller's own meal image in our bucket", () => {
    expect(allowedStorageImageUrl(ok, B, "alice")).toBe(ok);
  });
  for (const bad of [
    "http://169.254.169.254/latest/meta-data", "https://evil.example/x.jpg", "file:///etc/passwd",
    `http://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Falice%2Fa.jpg`,
    `https://firebasestorage.googleapis.com.evil.example/v0/b/${B}/o/meals%2Falice%2Fa.jpg`,
    `https://user:pw@firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Falice%2Fa.jpg`,
    `https://firebasestorage.googleapis.com:8443/v0/b/${B}/o/meals%2Falice%2Fa.jpg`,
    `https://firebasestorage.googleapis.com/v0/b/other-bucket/o/meals%2Falice%2Fa.jpg`,
    `https://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Fbob%2Fa.jpg`,
    `https://firebasestorage.googleapis.com/v0/b/${B}/o/posts%2Falice%2Fa.jpg`,
    `https://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Falice%2F..%2Fbob%2Fa.jpg`,
    "", null, 42,
  ]) {
    it(`rejects ${String(bad).slice(0, 60)}`, () => { expect(allowedStorageImageUrl(bad, B, "alice")).toBeNull(); });
  }
  it("rejects when no bucket configured", () => { expect(allowedStorageImageUrl(ok, undefined, "alice")).toBeNull(); });
});

describe("limits", () => {
  it("defaults match the approved quotas", () => {
    expect(DEFAULT_LIMITS).toEqual({ free: { mealPhotos: 3, mealText: 10 }, premium: { mealPhotos: 15, mealText: 30 }, closeDay: 3 });
  });
  it("server config overrides, garbage falls back", () => {
    const m = mergeLimits({ free: { mealPhotos: 5 }, premium: { mealText: "x" }, closeDay: -1 });
    expect(m.free).toEqual({ mealPhotos: 5, mealText: 10 });
    expect(m.premium).toEqual({ mealPhotos: 15, mealText: 30 });
    expect(m.closeDay).toBe(3);
  });
});

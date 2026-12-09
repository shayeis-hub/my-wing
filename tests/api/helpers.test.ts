import { describe, it, expect } from "vitest";
import { ownMealPath, docMediaPath } from "@/lib/server/imageUrl";
import { mergeLimits, DEFAULT_LIMITS } from "@/lib/server/limits";

const B = "my-bucket.appspot.com";
const ok = `https://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Falice%2Fa.jpg?alt=media&token=t`;

describe("S-10 ownMealPath / legacy URL parsing", () => {
  it("accepts own imagePath and own legacy URL", () => {
    expect(ownMealPath({ imagePath: "meals/alice/a.jpg" }, B, "alice")).toBe("meals/alice/a.jpg");
    expect(ownMealPath({ imageUrl: ok }, B, "alice")).toBe("meals/alice/a.jpg");
  });
  for (const bad of [
    { imageUrl: "http://169.254.169.254/latest/meta-data" }, { imageUrl: "https://evil.example/x.jpg" },
    { imageUrl: `https://firebasestorage.googleapis.com.evil.example/v0/b/${B}/o/meals%2Falice%2Fa.jpg` },
    { imageUrl: `https://firebasestorage.googleapis.com/v0/b/other/o/meals%2Falice%2Fa.jpg` },
    { imageUrl: `https://firebasestorage.googleapis.com/v0/b/${B}/o/meals%2Fbob%2Fa.jpg` },
    { imageUrl: `https://firebasestorage.googleapis.com/v0/b/${B}/o/posts%2Falice%2Fa.jpg` },
    { imagePath: "meals/bob/a.jpg" }, { imagePath: "meals/alice/../bob/a.jpg" }, { imagePath: "menus/alice/x/a.pdf" },
    { imagePath: "meals/alice/sub/a.jpg" }, { imagePath: 42 }, {},
  ]) {
    it(`rejects ${JSON.stringify(bad).slice(0, 70)}`, () => { expect(ownMealPath(bad as any, B, "alice")).toBeNull(); });
  }
  it("rejects without bucket", () => { expect(ownMealPath({ imageUrl: ok }, undefined, "alice")).toBeNull(); });
  it("docMediaPath prefers imagePath, falls back to legacy URL", () => {
    expect(docMediaPath({ imagePath: "posts/u/x.jpg", imageURL: ok }, B)).toBe("posts/u/x.jpg");
    expect(docMediaPath({ imageURL: ok }, B)).toBe("meals/alice/a.jpg");
    expect(docMediaPath({}, B)).toBeNull();
  });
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

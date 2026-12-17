import { describe, it, expect } from "vitest";
import { textOf } from "@/lib/ai/responseText";

describe("textOf", () => {
  it("returns the text when it is the first block", () => {
    expect(textOf([{ type: "text", text: "{\"a\":1}" }])).toBe("{\"a\":1}");
  });
  it("skips a thinking block that comes before the text", () => {
    expect(textOf([{ type: "thinking" }, { type: "text", text: "{\"a\":1}" }])).toBe("{\"a\":1}");
  });
  it("returns the fallback when there is no text block", () => {
    expect(textOf([{ type: "thinking" }])).toBe("");
    expect(textOf([], "{}")).toBe("{}");
  });
});

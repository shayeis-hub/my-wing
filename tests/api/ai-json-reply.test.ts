import { describe, expect, it, vi } from "vitest";
import { jsonReply } from "@/lib/ai/jsonReply";

const text = (t: string) => ({ content: [{ type: "text", text: t }] });

describe("jsonReply", () => {
  it("parses the JSON object from a reply that has a thinking block first", async () => {
    const request = vi.fn().mockResolvedValue({ content: [{ type: "thinking" }, { type: "text", text: 'x {"a":1} y' }] });
    expect(await jsonReply<{ a: number }>(request)).toEqual({ a: 1 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("retries once when the first reply is not valid JSON", async () => {
    const request = vi.fn().mockResolvedValueOnce(text('{"a": 1,}')).mockResolvedValueOnce(text('{"a":2}'));
    expect(await jsonReply<{ a: number }>(request)).toEqual({ a: 2 });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("throws after two failed attempts", async () => {
    const request = vi.fn().mockResolvedValue(text("no json here"));
    await expect(jsonReply(request)).rejects.toThrow("Claude did not return valid JSON");
    expect(request).toHaveBeenCalledTimes(2);
  });
});

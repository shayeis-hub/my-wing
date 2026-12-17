import { textOf } from "@/lib/ai/responseText";

type Reply = { content: readonly { type: string; text?: string }[] };

const MAX_ATTEMPTS = 2;

export async function jsonReply<T>(request: () => Promise<Reply>, fallback = ""): Promise<T> {
  let lastError: unknown = new Error("Claude did not return valid JSON");
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const match = textOf((await request()).content, fallback).match(/\{[\s\S]*\}/);
    if (!match) continue;
    try {
      return JSON.parse(match[0]) as T;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

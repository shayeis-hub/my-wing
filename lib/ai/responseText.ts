type Block = { type: string; text?: string };

// Newer models may return a thinking block before the text block, so content[0] is not always the text.
export function textOf(content: readonly Block[], fallback = ""): string {
  return content.find((b) => b.type === "text")?.text ?? fallback;
}

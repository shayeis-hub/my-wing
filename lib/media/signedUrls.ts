import { postAuthed } from "@/lib/utils/postAuthed";

export type MediaItem = { kind: "meal" | "post"; wingId: string; id: string };
type Entry = { url: string; expiresAt: number };

const cache = new Map<string, Entry>();
const waiters = new Map<string, Array<(e: Entry | null) => void>>();
let queue: MediaItem[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const SKEW_MS = 30_000; // renew a bit before the URL expires

export const mediaKey = (i: MediaItem) => `${i.kind}:${i.wingId}:${i.id}`;

async function flush() {
  const batch = queue.splice(0, 40);
  timer = null;
  if (queue.length) timer = setTimeout(flush, 0);
  const settle = (key: string, e: Entry | null) => (waiters.get(key) ?? []).forEach((w) => w(e));
  try {
    const res = await postAuthed("/api/media/sign", { items: batch });
    const urls: Record<string, Entry> = res.ok ? ((await res.json()).urls ?? {}) : {};
    for (const it of batch) {
      const k = mediaKey(it);
      const e = urls[k] ?? null;
      if (e) cache.set(k, e);
      settle(k, e);
      waiters.delete(k);
    }
  } catch {
    for (const it of batch) { settle(mediaKey(it), null); waiters.delete(mediaKey(it)); }
  }
}

/** Resolves a short-lived signed URL for one item (batched + cached until shortly before expiry). null = not allowed / unavailable. */
export function getSignedUrl(item: MediaItem): Promise<Entry | null> {
  const k = mediaKey(item);
  const hit = cache.get(k);
  if (hit && hit.expiresAt - SKEW_MS > Date.now()) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const list = waiters.get(k) ?? [];
    list.push(resolve);
    waiters.set(k, list);
    if (list.length === 1) queue.push(item);
    if (!timer) timer = setTimeout(flush, 20);
  });
}

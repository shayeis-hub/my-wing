import { AsyncLocalStorage } from "async_hooks";

/** Values read more than once while answering one request. Nothing is kept between requests. */
const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();
export const withRequestCache = <T>(fn: () => Promise<T>): Promise<T> => store.run(new Map(), fn);
export function oncePerRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cache = store.getStore();
  if (!cache) return load();
  if (!cache.has(key)) cache.set(key, load());
  return cache.get(key) as Promise<T>;
}

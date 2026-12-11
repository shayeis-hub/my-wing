/**
 * B-1: wraps a realtime subscription so that, once cleaned up, (a) the underlying listener is
 * really unsubscribed and (b) any late/queued callback is ignored and cannot touch the UI.
 */
export function guardedListen<T>(
  subscribe: (onData: (v: T) => void, onError: (e: unknown) => void) => () => void,
  onData: (v: T) => void,
  onError: (e: unknown) => void
): () => void {
  let active = true;
  const unsub = subscribe(
    (v) => { if (active) onData(v); },
    (e) => { if (active) onError(e); }
  );
  return () => { if (!active) return; active = false; unsub(); };
}

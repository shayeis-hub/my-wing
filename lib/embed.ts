import { useEffect, useState } from "react";

/** True when the app runs inside the Derech Keva portal: framed by another page, or started through /embed/start (sessionStorage flag). */
export function isEmbedded(w: { self: unknown; top: unknown; sessionStorage?: { getItem(k: string): string | null } } | undefined = typeof window === "undefined" ? undefined : window): boolean {
  if (!w) return false;
  try { if (w.self !== w.top) return true; } catch { return true; } // cross-origin top access throws: that means framed
  try { return w.sessionStorage?.getItem("wp-embed") === "1"; } catch { return false; }
}

/** Client hook: false on the server and on first render (no hydration mismatch), then the real value. */
export function useEmbedded(): boolean {
  const [v, setV] = useState(false);
  useEffect(() => { setV(isEmbedded()); }, []);
  return v;
}

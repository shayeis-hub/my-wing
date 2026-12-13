"use client";
import { useEffect } from "react";
import { CLIENT_BUILD } from "@/lib/clientBuild";
import { flushPendingCheckins, flushPendingWeights } from "@/lib/firebase/firestore";

/**
 * S-13 step 3 client guard. When the tab becomes visible again (the user is not mid-typing) it
 * (1) retries any locally stashed check-in, then (2) asks /api/version which build is live and
 * reloads if this tab runs an older one. Stale tabs are the only way a retired write path can
 * come back, so they are refreshed instead of waited out.
 */
export function useVersionGuard(uid: string | undefined) {
  useEffect(() => {
    if (CLIENT_BUILD === "dev") return;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        if (uid) { await flushPendingCheckins(uid); await flushPendingWeights(uid); }
        const r = await fetch("/api/version", { cache: "no-store" });
        const j = (await r.json()) as { build?: string };
        if (j.build && j.build !== "dev" && j.build !== CLIENT_BUILD) window.location.reload();
      } catch { /* offline: try again next time */ } finally { busy = false; }
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    check();
    return () => { document.removeEventListener("visibilitychange", check); window.removeEventListener("online", check); };
  }, [uid]);
}

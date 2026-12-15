"use client";

import { useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { getTrackingSyncStatus, runTrackingSync } from "@/lib/club/trackingSyncClient";

/**
 * App -> Derech Keva tracking sync (stage 2): once per sign-in session, and again when the app comes back to the foreground after 30 minutes,
 * asks the server to send the last 40 days. The server sends nothing unless the flag is on, the user gave consent and is linked to a club seat.
 * Silent on any failure; never blocks the app.
 */
const GAP_MS = 30 * 60_000;
export function ClubTrackingSync() {
  const { firebaseUser } = useAuth();
  const uid = firebaseUser?.uid ?? null;
  useEffect(() => {
    if (!firebaseUser || !uid) return;
    let cancelled = false, last = 0;
    const user = firebaseUser;
    async function run() {
      if (cancelled || Date.now() - last < GAP_MS) return;
      last = Date.now();
      try {
        const token = await user.getIdToken();
        const s = await getTrackingSyncStatus(token);
        if (!cancelled && s.enabled && s.consent && s.linked) await runTrackingSync(token);
      } catch { /* silent */ }
    }
    run();
    const onVisible = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [uid]);
  return null;
}

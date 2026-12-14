"use client";

import { useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useLanguage } from "@/lib/i18n";
import { linkMessage } from "@/lib/club/linkMessage";

/**
 * Derech Keva link (PR 3c): once per sign-in, asks the server whether the signed-in (verified) e-mail has a seat in a club wing
 * and, if so, connects the user to that app wing. The server decides everything; this only calls it and shows one message.
 * When the server flag is off it answers { enabled:false } and nothing visible happens. Failures are silent (never blocks the app).
 * A "retry" answer (user document not created yet, club unreachable) is tried again a few times, 20 s apart.
 */
const MAX_TRIES = 3;
const RETRY_MS = 20_000;
const doneKey = (uid: string) => `clubLinkDone:${uid}`;

export function ClubLinkSync() {
  const { firebaseUser } = useAuth();
  const { lang } = useLanguage();
  const uid = firebaseUser?.uid ?? null;

  useEffect(() => {
    if (!firebaseUser || !uid) return;
    try { if (sessionStorage.getItem(doneKey(uid))) return; } catch { /* storage unavailable: just try */ }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const user = firebaseUser;

    async function attempt(n: number) {
      if (cancelled) return;
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/club/link", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return;
        const j = await res.json();
        if (cancelled) return;
        if (j?.retry && n < MAX_TRIES) { timer = setTimeout(() => attempt(n + 1), RETRY_MS); return; }
        try { sessionStorage.setItem(doneKey(user.uid), "1"); } catch { /* ignore */ }
        if (j?.linked && !j.again && typeof j.wingName === "string") {
          const toast = (await import("react-hot-toast")).default;
          toast.success(linkMessage(lang, j.wingName));
        }
      } catch { /* silent */ }
    }
    attempt(1);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
    // lang is read only when the message is shown; a language change must not re-trigger the call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  return null;
}

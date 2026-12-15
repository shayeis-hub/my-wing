"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useAuth } from "@/hooks/useAuth";
import { useLanguage } from "@/lib/i18n";
import { Switch } from "@/components/ui/Switch";
import { TRACKING_SYNC_TEXT, getTrackingSyncStatus, runTrackingSync, setTrackingSyncConsent, type TrackingSyncStatus } from "@/lib/club/trackingSyncClient";

/** Settings card for the tracking sync. Renders nothing unless the server flag is on and the user is linked to a club seat. */
export function ClubTrackingSyncCard() {
  const { firebaseUser } = useAuth();
  const { lang } = useLanguage();
  const t = TRACKING_SYNC_TEXT[lang === "he" ? "he" : "en"];
  const [s, setS] = useState<TrackingSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!firebaseUser) return;
    let off = false;
    firebaseUser.getIdToken().then(getTrackingSyncStatus).then((r) => { if (!off) setS(r); }).catch(() => {});
    return () => { off = true; };
  }, [firebaseUser]);
  if (!firebaseUser || !s?.enabled || !s.linked) return null;

  async function change(next: boolean) {
    if (busy || !firebaseUser) return;
    setBusy(true);
    try {
      const token = await firebaseUser.getIdToken();
      if (await setTrackingSyncConsent(token, next)) {
        setS({ ...s!, consent: next });
        if (next) void runTrackingSync(token);
        toast.success(t.saved);
      } else toast.error(t.failed);
    } finally { setBusy(false); }
  }
  return (
    <section className="bg-wing-surface border border-wing-border rounded-[20px] p-5 flex items-start gap-3">
      <div className="flex-1">
        <p className="text-sm font-bold text-wing-ink">{t.title}</p>
        <p className="text-xs text-wing-muted mt-1 leading-relaxed">{t.body}</p>
      </div>
      <Switch checked={!!s.consent} onChange={() => change(!s.consent)} disabled={busy} label={t.title} />
    </section>
  );
}

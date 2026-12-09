"use client";

import { useState } from "react";
import { sendEmailVerification } from "firebase/auth";
import toast from "react-hot-toast";
import { useAuth } from "@/hooks/useAuth";
import { useLanguage } from "@/lib/i18n";

/**
 * Non-blocking reminder for e-mail/password accounts whose address is not yet
 * verified. Verified e-mail is what lets us safely honour address-based
 * entitlements (lifetime access, dietitian grants). Google/Apple accounts are
 * already verified and never see this. Never blocks anything.
 */
export function VerifyEmailBanner() {
  const { firebaseUser } = useAuth();
  const { lang } = useLanguage();
  const [sent, setSent] = useState(false);
  const [hidden, setHidden] = useState(false);
  const he = lang === "he";

  const u = firebaseUser;
  if (!u || hidden || u.emailVerified || !u.email) return null;
  if (!u.providerData.some((p) => p.providerId === "password")) return null;

  async function send() {
    try {
      await sendEmailVerification(u!);
      setSent(true);
      toast.success(he ? "שלחנו מייל אימות" : "Verification e-mail sent");
    } catch {
      toast.error(he ? "לא הצלחנו לשלוח, נסו שוב מאוחר יותר" : "Could not send, please try later");
    }
  }
  async function check() {
    await u!.reload();
    if (u!.emailVerified) { await u!.getIdToken(true); setHidden(true); toast.success(he ? "המייל אומת" : "E-mail verified"); }
    else toast(he ? "עוד לא אומת" : "Not verified yet");
  }

  return (
    <div className="mx-4 mt-3 rounded-2xl border border-wing-border bg-wing-surface px-3 py-2 text-xs text-wing-ink flex flex-wrap items-center gap-2" role="status">
      <span className="flex-1 min-w-[180px]">{he ? "אמתו את כתובת המייל כדי לשמור על הזכויות שלכם בחשבון." : "Verify your e-mail to keep your account benefits safe."}</span>
      <button onClick={send} className="font-bold underline">{sent ? (he ? "שליחה חוזרת" : "Resend") : (he ? "שלחו לי מייל אימות" : "Send verification e-mail")}</button>
      {sent && <button onClick={check} className="font-bold underline">{he ? "אימתתי" : "I verified"}</button>}
      <button onClick={() => setHidden(true)} aria-label={he ? "סגירה" : "Dismiss"} className="px-1">×</button>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import toast from "react-hot-toast";
import { Switch } from "@/components/ui/Switch";
import { loadSharing, saveSharing, type SharingKey, type SharingState } from "@/lib/sharingPrefs";

type Row = { key: SharingKey; title: string; desc: string; needs?: SharingKey };

export function sharingSummary(s: SharingState | null, isHe: boolean): string {
  if (!s) return isHe ? "טוען" : "Loading";
  const n = [s.shareName, s.shareMeals, s.sharePhotos, s.shareProgress].filter(Boolean).length;
  return n === 0 ? (isHe ? "הכול פרטי" : "Everything is private") : isHe ? `${n} מתוך 4 משותפים` : `${n} of 4 shared`;
}

export function SharingSection({ isHe, state, onState }: { isHe: boolean; state: SharingState | null; onState: (s: SharingState) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (state) return;
    loadSharing().then(onState, () => setFailed(true));
  }, [state, onState]);

  const rows: Row[] = [
    { key: "shareName", title: isHe ? "שם ותמונה" : "Name and photo", desc: isHe ? "כשהמתג כבוי, אחרים במבנה רואים אותך כ\"מישהו במבנה\", בלי שם ובלי תמונה" : "When off, others in your wing see you as \"Someone in the wing\", with no name or photo" },
    { key: "shareMeals", title: isHe ? "ארוחות" : "Meals", desc: isHe ? "שם הארוחה והקלוריות שלה יוצגו לחברי המבנה. הערות וערכים תזונתיים נשארים אצלך" : "The meal name and its calories are shown to your wing. Notes and nutrition values stay with you" },
    { key: "sharePhotos", title: isHe ? "תמונות ארוחה" : "Meal photos", desc: "", needs: "shareMeals" },
    { key: "shareProgress", title: isHe ? "התקדמות וצ'ק-אין" : "Progress and check-ins", desc: isHe ? "רצף ימים, צ'ק-אין וצעדים יוצגו לחברי המבנה. מצב רוח והערות לא יוצגו" : "Streak, check-ins and steps are shown to your wing. Mood and notes are not" },
  ];

  async function change(key: SharingKey, value: boolean) {
    if (!state || busy) return;
    const patch: Partial<Record<SharingKey, boolean>> = { [key]: value };
    if (key === "shareMeals" && !value && state.sharePhotos) patch.sharePhotos = false; // photos depend on meals
    setBusy(true);
    try {
      const r = await saveSharing(state.revision, patch);
      if ("conflict" in r) {
        toast.error(isHe ? "ההגדרות עודכנו ממכשיר אחר ונטענו מחדש." : "Settings were changed on another device and reloaded.");
        onState(await loadSharing());
      } else onState(r);
    } catch {
      toast.error(isHe ? "לא הצליח לשמור" : "Failed to save");
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <p className="text-xs text-wing-muted">{isHe ? "לא הצליח לטעון" : "Failed to load"}</p>;

  return (
    <div>
      <p className="text-xs text-wing-muted leading-snug pt-3 mb-4 border-t border-wing-border">
        {isHe ? "אפשר לבחור מה חברי המבנה רואים. כל מתג כבוי עד שיופעל." : "Choose what your wing can see. Every switch is off until you turn it on."}
      </p>
      <div className="space-y-4">
        {rows.map((r) => {
          const blocked = r.needs ? !state?.[r.needs] : false;
          const desc = r.key === "sharePhotos"
            ? blocked ? (isHe ? "זמין רק כשהמתג \"ארוחות\" דלוק" : "Available only when \"Meals\" is on") : (isHe ? "תמונת הארוחה תוצג לחברי המבנה" : "The meal photo is shown to your wing")
            : r.desc;
          return (
            <div key={r.key} className={`flex items-start justify-between gap-3 ${blocked ? "opacity-50" : ""}`}>
              <div className="flex-1">
                <p className="text-sm font-semibold text-wing-ink">{r.title}</p>
                <p className="text-xs text-wing-muted mt-0.5 leading-snug">{desc}</p>
              </div>
              <Switch checked={!!state?.[r.key] && !blocked} onChange={(v) => change(r.key, v)} disabled={!state || busy || blocked} label={r.title} />
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-2.5 rounded-[14px] bg-wing-elevated border border-wing-border p-3 mt-4 text-xs text-wing-muted leading-snug">
        <Lock size={16} className="flex-shrink-0" />
        <span>{isHe ? "המשקל שלך פרטי תמיד ואינו מוצג לחברי המבנה." : "Your weight is always private and never shown to your wing."}</span>
      </div>
      <div className="flex items-center gap-2.5 rounded-[14px] bg-wing-elevated border border-wing-border p-3 mt-2 text-xs text-wing-muted leading-snug">
        <Lock size={16} className="flex-shrink-0" />
        <span>{isHe ? "המאמן שלך רואה נתונים לפי ההסכמה שניתנה בהזמנה." : "Your coach sees data according to the consent given in the invitation."}</span>
      </div>
      <p className="text-xs text-wing-subtle mt-3 leading-snug">
        {isHe ? "כיבוי מתג חל מיד. מה שפורסם בקיר או בפיד מרצונך נשאר במקומו." : "Turning a switch off takes effect immediately. What you chose to post on the wall or feed stays."}
      </p>
    </div>
  );
}

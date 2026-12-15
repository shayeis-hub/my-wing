/** Client helpers for the app -> club tracking sync (stage 2). The server decides everything; failures are silent. */
export type TrackingSyncStatus = { enabled: boolean; consent?: boolean; linked?: boolean };

async function call(token: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<any | null> {
  try {
    const res = await fetch("/api/club/tracking-sync", { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}
export const getTrackingSyncStatus = async (token: string): Promise<TrackingSyncStatus> => (await call(token, "GET")) ?? { enabled: false };
export const setTrackingSyncConsent = async (token: string, consent: boolean): Promise<boolean> => (await call(token, "PUT", { consent }))?.consent === consent;
export const runTrackingSync = (token: string) => call(token, "POST");

/** Texts shown next to the switch (Hebrew uses plain hyphens only, no gendered address). */
export const TRACKING_SYNC_TEXT = {
  he: {
    title: "שיתוף נתוני מעקב עם דרך קבע",
    body: "כשהאפשרות פעילה, המים, הצעדים והירקות שמתועדים באפליקציה נשלחים לחשבון האישי שלך במועדון, ומופיעים במסך המעקב שם. הנתונים נשלחים רק לחשבון שלך ולא נחשפים לחברי הכנף. אפשר לכבות בכל רגע. כיבוי עוצר שליחה חדשה, ומה שכבר נשלח נשאר במועדון.",
    saved: "ההעדפה נשמרה", failed: "לא הצלחנו לשמור את ההעדפה",
  },
  en: {
    title: "Share tracking data with Derech Keva",
    body: "When this is on, the water, steps and vegetables you log in the app are sent to your personal account in the club and shown on its tracking screen. The data goes only to your own account and is never shown to your wing. You can turn it off at any time. Turning it off stops new sending; what was already sent stays in the club.",
    saved: "Preference saved", failed: "Could not save the preference",
  },
} as const;

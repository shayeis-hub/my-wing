import { Resend } from "resend";
import { admin, getAdminApp } from "@/lib/firebase/admin";

type Env = Record<string, string | undefined>;
export type AlertStatus = "sent" | "failed" | "not_configured" | "duplicate";

const SUBJECT = "דרך קבע: פנייה דחופה ממתינה";
const body = (link: string) => `פנייה בדרך קבע מסומנת לטיפול דחוף.\nהפרטים נמצאים רק בממשק המאובטח: ${link}`;

/** One e-mail per episode, with no name, text or category. The outcome is recorded; a failed or unconfigured attempt may be retried. */
export async function alertStaff(key: string, env: Env = process.env): Promise<AlertStatus> {
  getAdminApp();
  const db = admin.firestore();
  const ref = db.doc(`clubSafetyAlerts/${key}`);
  const at = new Date().toISOString();
  const claimed = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as { status?: string; attempts?: number } | undefined;
    if (cur?.status === "sent" || cur?.status === "sending") return false;
    tx.set(ref, { status: "sending", attempts: (cur?.attempts ?? 0) + 1, updatedAt: at }, { merge: true });
    return true;
  });
  if (!claimed) return "duplicate";
  const finish = async (status: Exclude<AlertStatus, "duplicate">) => {
    await ref.set({ status, updatedAt: new Date().toISOString() }, { merge: true });
    if (status !== "sent") console.error("safety alert not delivered:", status);
    return status;
  };
  const apiKey = env.RESEND_API_KEY, to = env.SAFETY_ALERT_TO, portal = env.CLUB_PORTAL_URL;
  if (!apiKey || !to || !portal) return finish("not_configured");
  try {
    const { error } = await new Resend(apiKey).emails.send({ from: env.CONTACT_FROM_EMAIL || "Wingpact <onboarding@resend.dev>", to: to.split(",").map((s) => s.trim()), subject: SUBJECT, text: body(portal) });
    return finish(error ? "failed" : "sent");
  } catch {
    return finish("failed");
  }
}

import { admin, getAdminApp } from "@/lib/firebase/admin";
import { canAccess, nowIso } from "@/lib/server/v1/content";

/**
 * Derech Keva club inbox (in-app only). users/{uid}/clubInbox/{id}. No push, no e-mail, no external provider.
 * Content is deliberately minimal and FIXED by kind: a notification says THAT something happened and where to look, never WHAT was said.
 * It never carries conversation text, weight, mood, notes or tracking data. Only entitled members get notifications, and only for things
 * that concern them (their own conversation; sessions they are registered for). Documents are written by the server only.
 *   coach_reply        id "coach_reply"                 one slot per member: a new staff reply re-opens it as unread (no pile-up)
 *   session_changed    id "sc_{sessionId}_{revision}"   material change (date, time, duration, link) to a session the member registered for
 *   session_cancelled  id "sx_{sessionId}"              the session was cancelled
 * Ids are deterministic, so a retried fan-out never duplicates a notification.
 * Future delivery (push/e-mail, reminders, Shabbat and holiday quiet times) is NOT built here: it would read these docs, and the quiet-time
 * choice belongs to the member's preferences at that stage.
 */
export const INBOX_LIMIT = 50;
export type InboxKind = "coach_reply" | "session_changed" | "session_cancelled";
export type InboxItem = { id: string; kind: InboxKind; title: string; target: { page: "chat" | "events"; id?: string }; sessionTitle?: string; createdAt: string; read: boolean };

export const inboxCol = (uid: string) => { getAdminApp(); return admin.firestore().collection(`users/${uid}/clubInbox`); };
const TITLES: Record<InboxKind, string> = {
  coach_reply: "יש מענה חדש מהצוות בשיחה שלך",
  session_changed: "פרטי מפגש שנרשמת אליו עודכנו",
  session_cancelled: "מפגש שנרשמת אליו בוטל",
};
export const titleFor = (k: InboxKind) => TITLES[k];

const view = (id: string, d: any): InboxItem => ({
  id, kind: d.kind, title: TITLES[d.kind as InboxKind] ?? "עדכון חדש", target: d.target,
  ...(d.sessionTitle ? { sessionTitle: d.sessionTitle } : {}), createdAt: d.createdAt, read: !!d.readAt,
});

/** With `since` only newer notifications are read, and the screen merges them into what it already has. */
export async function listInbox(uid: string, since?: string) {
  const cursor = new Date(Date.now() - 60_000).toISOString();
  const col = inboxCol(uid);
  const s = await (since ? col.where("createdAt", ">=", since) : col).orderBy("createdAt", "desc").limit(INBOX_LIMIT).get();
  const items = s.docs.map((d) => view(d.id, d.data()));
  return { owner: uid, items, partial: !!since, cursor, unread: items.filter((i) => !i.read).length };
}

/** Marks the caller's OWN notifications read (ids that are not theirs simply do not exist under their path). Idempotent. */
export async function markRead(uid: string, ids: string[] | "all") {
  const db = admin.firestore();
  const targets = ids === "all" ? (await inboxCol(uid).orderBy("createdAt", "desc").limit(INBOX_LIMIT).get()).docs.filter((d) => !(d.data() as any).readAt).map((d) => inboxCol(uid).doc(d.id))
    : ids.map((id) => inboxCol(uid).doc(id));
  const at = nowIso();
  let changed = 0;
  await db.runTransaction(async (tx) => {
    const snaps = [];
    for (const r of targets) snaps.push(await tx.get(r));
    snaps.forEach((s, i) => { if (s.exists && !(s.data() as any).readAt) { tx.set(targets[i], { ...(s.data() as any), readAt: at }); changed++; } });
  });
  return changed;
}

const entitled = (uid: string) => canAccess(uid, false, { id: "club", access: "חברים" });

/** One slot per member: a new staff reply (re)opens it as unread. Nothing about the reply itself is stored. */
export async function notifyCoachReply(uid: string): Promise<boolean> {
  if (!(await entitled(uid))) return false;
  await inboxCol(uid).doc("coach_reply").set({ kind: "coach_reply", target: { page: "chat" }, createdAt: nowIso(), readAt: null });
  return true;
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
/** Fan-out to the REGISTERED, still entitled attendees of a session. Best effort after the admin change committed; ids make a retry safe. */
export async function notifySessionChange(kind: "session_changed" | "session_cancelled", sessionId: string, sessionTitle: string, revision: number, attendeeIds: string[]): Promise<number> {
  const id = kind === "session_cancelled" ? `sx_${sessionId}` : `sc_${sessionId}_${revision}`;
  let n = 0;
  for (const part of chunk([...new Set(attendeeIds)], 20)) {
    await Promise.all(part.map(async (uid) => {
      try {
        if (!(await entitled(uid))) return;
        await inboxCol(uid).doc(id).set({ kind, target: { page: "events", id: sessionId }, sessionTitle: sessionTitle.slice(0, 120), createdAt: nowIso(), readAt: null });
        n++;
      } catch (e) { console.error("inbox fan-out failed", kind, e instanceof Error ? e.message : "unknown"); }
    }));
  }
  return n;
}

/** What counts as a change members must hear about: when it happens or how to join. Title/description/capacity edits are not notified. */
export const MATERIAL_SESSION_FIELDS = ["date", "time", "durationMin", "joinUrl"] as const;
export const materialChange = (before: any, after: any) => MATERIAL_SESSION_FIELDS.some((f) => before?.[f] !== after?.[f]);

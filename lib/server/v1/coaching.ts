import { createHash, randomUUID } from "crypto";
import { wantsHuman } from "@/lib/server/v1/coachingHandoff";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { canAccess, isAdminUid, nowIso, publishedRef, validId } from "@/lib/server/v1/content";
import { AI_TIMEOUT_MS, LocalCoachingAi, withTimeout, type CoachingAiProvider, type CoachingSource } from "@/lib/server/v1/coachingAi";
import { makeRefund, reserveUsage } from "@/lib/server/limits";
import { loadPersonalContext } from "@/lib/server/ai/personalContext";
import { chooseCoachingAi } from "@/lib/server/ai/providers";
import { logReplyFailure } from "@/lib/server/ai/replyFailure";
import { aiLimits, dailyLimit, monthKey, pickProvider, releaseMonthly, reserveMonthly, type Degraded } from "@/lib/server/ai/gateway";
import { notifyCoachReply } from "@/lib/server/v1/inbox";
import { T } from "@/lib/server/safety/texts";
import { detectRisk, unsafeReply } from "@/lib/server/safety/detect";
import { decide, type SafetyState } from "@/lib/server/safety/decide";
import { checkRisk, defaultClassifier, logSafety, type Classify } from "@/lib/server/safety/check";
import { alertStaff } from "@/lib/server/safety/alert";
import { hasChatConsent } from "@/lib/server/safety/consent";

/**
 * Derech Keva coaching (AI + human) - server side.
 *   users/{uid}/coachingThread/main        private thread state: mode ai|waiting|human, epoch, seq, assignedTo
 *   users/{uid}/coachingMessages/{id}      private messages: author member|ai|staff|system
 *   clubCoaching/{uid}                     staff-visible STATUS mirror (display name, mode, timestamps, awaitingStaff). No text.
 * Messages are readable only by their owner and by admins through the admin routes. The AI input is the member's own words and
 * published club content they may read: never weight, mood, notes, tracking, profile or onboarding data.
 * State changes bump `epoch`; an AI reply is delivered only if the epoch it started with is still current (a staff takeover
 * during generation discards it), and its id is derived from the member message id (no duplicate on retry).
 */
export type Mode = "ai" | "waiting" | "human";
export const TEXT_MAX = 1000;
export const HISTORY_LIMIT = 100;
/** How many messages a screen loads at first, and per "older messages" request. */
export const PAGE_SIZE = 30;
/** How many recent messages the safety check and the model history are built from. */
const CONTEXT_SIZE = 30;
const LIST_OVERLAP_MS = 60_000;
/** `after`: only newer messages (polling). `before`: one older page. Neither: the latest page. */
export type MsgCursor = { after?: number; before?: number };
const dayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

export const threadRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/coachingThread/main`); };
export const msgRef = (uid: string, id: string) => { getAdminApp(); return admin.firestore().doc(`users/${uid}/coachingMessages/${id}`); };
export const msgCol = (uid: string) => { getAdminApp(); return admin.firestore().collection(`users/${uid}/coachingMessages`); };
export const mirrorRef = (uid: string) => { getAdminApp(); return admin.firestore().doc(`clubCoaching/${uid}`); };

export type Thread = { mode: Mode; epoch: number; seq: number; requestedAt: string | null; assignedTo: string | null; assignedName: string | null; createdAt: string; updatedAt: string; safety?: SafetyState | null; safetyClearedSeq?: number; askedMedical?: boolean; safetyClearedBy?: string; safetyClearedAt?: string };
const fresh = (at: string): Thread => ({ mode: "ai", epoch: 0, seq: 0, requestedAt: null, assignedTo: null, assignedName: null, createdAt: at, updatedAt: at });
export type Author = "member" | "ai" | "staff" | "system";
export type Msg = { id: string; seq: number; author: Author; text: string; at: string; by?: string; sourceIds?: string[]; links?: SourceLink[]; contextUsed?: boolean; safety?: boolean; diag?: string };
export type SourceLink = { id: string; title: string; kind: string };

export function parseText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= TEXT_MAX ? t : null;
}
export const cid = (uid: string, key: string) => "c_" + createHash("sha256").update(uid + ":" + key).digest("hex").slice(0, 24);
export const validClientId = (k: unknown): k is string => typeof k === "string" && /^[\w-]{8,64}$/.test(k);

/** `staff` adds the failure code of a fixed fallback reply; a member never receives it. */
const pub = (id: string, d: any, staff = false): Msg => ({ ...(staff && d.diag ? { diag: d.diag } : {}), id, seq: d.seq, author: d.author, text: d.text, at: d.at, ...(d.by ? { by: d.by } : {}), ...(d.sourceIds ? { sourceIds: d.sourceIds } : {}), ...(d.contextUsed ? { contextUsed: true } : {}), ...(d.safety ? { safety: true } : {}) });
/** What the member is told about an open flag, without its category: only safety replies, or food guidance paused. */
const safetyReview = (t: Thread): "safety" | "food" | null => (!t.safety ? null : t.safety.level === "immediate" || t.safety.categories.includes("selfHarm") ? "safety" : "food");
const threadPub = (t: Thread) => ({ safetyReview: safetyReview(t), mode: t.mode, requestedAt: t.requestedAt, assignedName: t.assignedName, updatedAt: t.updatedAt });

async function readThread(uid: string): Promise<Thread> {
  const s = await threadRef(uid).get();
  return s.exists ? (s.data() as Thread) : fresh(nowIso());
}
export async function listMessages(uid: string, limit = PAGE_SIZE, staff = false): Promise<Msg[]> {
  const s = await msgCol(uid).orderBy("seq", "desc").limit(limit).get();
  return s.docs.map((d) => pub(d.id, d.data(), staff)).reverse();
}
/** Reads only what the cursor asks for. When nothing is newer than `after`, no message document is read at all. */
async function messagesFor(uid: string, t: Thread, cur: MsgCursor, staff = false) {
  if (cur.after !== undefined) {
    if (t.seq <= cur.after) return { messages: [] as Msg[], partial: true };
    const s = await msgCol(uid).where("seq", ">", cur.after).orderBy("seq", "asc").limit(HISTORY_LIMIT).get();
    return { messages: s.docs.map((d) => pub(d.id, d.data(), staff)), partial: true };
  }
  if (cur.before !== undefined) {
    const s = await msgCol(uid).where("seq", "<", cur.before).orderBy("seq", "desc").limit(PAGE_SIZE).get();
    const messages = s.docs.map((d) => pub(d.id, d.data(), staff)).reverse();
    return { messages, partial: true, hasMore: messages.length === PAGE_SIZE && messages[0].seq > 1 };
  }
  const messages = await listMessages(uid, PAGE_SIZE, staff);
  return { messages, partial: false, hasMore: messages.length === PAGE_SIZE && messages[0].seq > 1 };
}
/** Turns stored source ids into openable items, checked now: an item since unpublished or no longer permitted gets no link. */
async function withLinks(uid: string, messages: Msg[]): Promise<Msg[]> {
  const ids = [...new Set(messages.flatMap((m) => (m.author === "ai" ? m.sourceIds ?? [] : [])))].filter(validId);
  if (!ids.length) return messages;
  const adminFlag = await isAdminUid(uid);
  const found = new Map<string, SourceLink>();
  await Promise.all(ids.map(async (id) => {
    const s = await publishedRef(id).get();
    if (!s.exists) return;
    const c = s.data() as { title?: unknown; kind?: unknown; access: string };
    if (await canAccess(uid, adminFlag, { id, access: c.access })) found.set(id, { id, title: String(c.title ?? ""), kind: String(c.kind ?? "") });
  }));
  return messages.map((m) => {
    const links = m.author === "ai" ? (m.sourceIds ?? []).flatMap((id) => found.get(id) ?? []) : [];
    return links.length ? { ...m, links } : m;
  });
}
export async function ownView(uid: string, cur: MsgCursor = {}) {
  const t = await readThread(uid);
  const page = await messagesFor(uid, t, cur);
  // Consent is read on the full load only; a poll or an older page leaves the screen's value as it is.
  return { entitled: true, owner: uid, thread: threadPub(t), ...page, messages: await withLinks(uid, page.messages), ...(page.partial ? {} : { aiConsent: await hasChatConsent(uid) }) };
}

type Tx = FirebaseFirestore.Transaction;
/** Writes one message and updates thread + staff mirror inside the caller's transaction. */
function writeMsg(tx: Tx, uid: string, t: Thread, id: string, m: { author: Author; text: string; by?: string; sourceIds?: string[]; contextUsed?: boolean; safety?: boolean; diag?: string }, at: string, mirrorExtra: Record<string, unknown> = {}) {
  t.seq += 1; t.updatedAt = at;
  tx.set(msgRef(uid, id), { seq: t.seq, author: m.author, text: m.text, at, ...(m.by ? { by: m.by } : {}), ...(m.sourceIds ? { sourceIds: m.sourceIds } : {}), ...(m.contextUsed ? { contextUsed: true } : {}), ...(m.safety ? { safety: true } : {}), ...(m.diag ? { diag: m.diag } : {}) });
  tx.set(threadRef(uid), t);
  return t;
}
/** Firestore transactions need every read BEFORE the first write: read the mirror up front, write it with writeMirror. */
async function readMirror(tx: Tx, uid: string): Promise<any> {
  const cur = await tx.get(mirrorRef(uid));
  return cur.exists ? (cur.data() as any) : {};
}
function writeMirror(tx: Tx, uid: string, t: Thread, prev: any, extra: Record<string, unknown>) {
  tx.set(mirrorRef(uid), { displayName: prev.displayName ?? null, lastMessageAt: prev.lastMessageAt ?? null, lastMemberAt: prev.lastMemberAt ?? null, awaitingStaff: !!prev.awaitingStaff, ...extra, safety: t.safety?.level ?? null, mode: t.mode, requestedAt: t.requestedAt, assignedName: t.assignedName, updatedAt: t.updatedAt });
}
async function displayName(uid: string): Promise<string | null> {
  const s = await admin.firestore().doc(`users/${uid}`).get();
  const n = s.exists ? (s.data() as { displayName?: unknown }).displayName : null;
  if (typeof n === "string" && n.trim()) return n.trim().slice(0, 60);
  const u = await admin.auth().getUser(uid).catch(() => null);
  const profile = u?.displayName?.trim() || u?.email?.split("@")[0]?.trim() || "";
  return profile ? profile.slice(0, 60) : null;
}

async function sourcesFor(uid: string, adminFlag: boolean): Promise<CoachingSource[]> {
  getAdminApp();
  const snap = await admin.firestore().collection("contentPublished").limit(200).get();
  const out: CoachingSource[] = [];
  for (const d of snap.docs) {
    const c = d.data() as any;
    if (await canAccess(uid, adminFlag, { id: d.id, access: c.access })) out.push({ id: d.id, title: String(c.title ?? ""), kind: String(c.kind ?? ""), topic: String(c.topic ?? ""), summary: String(c.summary ?? "") });
  }
  return out;
}

export type SendResult = { replay: boolean; aiDelivered: boolean; aiSkipped?: "mode" | "quota" | "error" | "superseded" | "handoff"; safety?: boolean; aiDegraded?: Exclude<Degraded, null> };
const REFERS = /רופא|איש מקצוע|ייעוץ רפואי|רוקח/;
/** Member sends a message. In AI mode the provider answers (once, only if the thread is still in AI mode when it finishes). */
export async function sendMemberMessage(uid: string, adminFlag: boolean, text: string, clientId: string | null, provider: CoachingAiProvider = chooseCoachingAi(), timeoutMs = AI_TIMEOUT_MS, classify: Classify | null = defaultClassifier()): Promise<SendResult> {
  getAdminApp();
  const db = admin.firestore();
  const id = clientId ? cid(uid, clientId) : "m_" + randomUUID().replace(/-/g, "");
  const at = nowIso();
  const started = await db.runTransaction(async (tx) => {
    const existing = await tx.get(msgRef(uid, id));
    if (existing.exists) return { replay: true as const };
    const ts = await tx.get(threadRef(uid));
    const t = ts.exists ? (ts.data() as Thread) : fresh(at);
    const prev = await readMirror(tx, uid);
    const name = await displayName(uid);
    writeMsg(tx, uid, t, id, { author: "member", text }, at);
    writeMirror(tx, uid, t, prev, { displayName: name, lastMessageAt: at, lastMemberAt: at, awaitingStaff: t.mode !== "ai" });
    return { replay: false as const, mode: t.mode, epoch: t.epoch, safety: t.safety ?? null, clearedSeq: t.safetyClearedSeq ?? 0, askedMedical: !!t.askedMedical };
  });
  // A retry after a failure must not lose the emergency referral: the message was saved but no reply was.
  if (started.replay) return { replay: true, aiDelivered: false, ...((await recoverSafetyReply(uid, id, text, at)) ? { safety: true } : {}) };
  // Safety runs before the mode, quota, rate and budget checks: an emergency is answered even when the assistant is off.
  const t0 = Date.now();
  const consent = await hasChatConsent(uid);
  const earlier = consent ? (await listMessages(uid, CONTEXT_SIZE)).filter((m) => m.author === "member" && m.id !== id && m.seq > started.clearedSeq).slice(-6).map((m) => m.text) : [];
  const risk = await checkRisk(text, earlier, classify, consent);
  const danger = risk.findings.some((f) => f.level === "immediate");
  const relevant = started.mode === "ai" || (started.askedMedical && started.mode !== "human") || danger || (started.mode === "waiting" && (!!started.safety || risk.findings.length > 0));
  const decision = relevant ? decide({ text, findings: risk.findings, prior: started.safety, checked: risk.checked, now: at, askedMedical: started.askedMedical }) : null;
  void logSafety({ categories: risk.findings.map((f) => f.category), layer: risk.layer, level: decision?.state?.level ?? null, failure: risk.failure, latencyMs: Date.now() - t0, costUsd: risk.costUsd, path: !decision?.reply ? "assistant" : risk.findings.length ? "fixed_" + risk.layer : "fixed_flag", referral: risk.referral });
  if (decision?.reply) {
    await sendSafetyReply(uid, "sf_" + id, decision, decision.reply === T.unchecked && risk.failure ? `classifier: ${risk.failure}` : undefined);
    if (wantsHuman(text)) await transition(uid, "request_human", null);
    return { replay: false, aiDelivered: true, safety: true };
  }
  if (started.askedMedical) await threadRef(uid).set({ askedMedical: false }, { merge: true });
  if (started.mode !== "ai") return { replay: false, aiDelivered: false, aiSkipped: "mode" };
  if (wantsHuman(text)) {
    await transition(uid, "request_human", null);
    return { replay: false, aiDelivered: false, aiSkipped: "handoff" };
  }

  const date = dayKey();
  const systemNote = async (key: string, body: string, diag?: string) => {
    await db.runTransaction(async (tx) => {
      const ex = await tx.get(msgRef(uid, key)); if (ex.exists) return;
      const ts = await tx.get(threadRef(uid)); const t = ts.exists ? (ts.data() as Thread) : fresh(nowIso());
      writeMsg(tx, uid, t, key, { author: "system", text: body, ...(diag ? { diag } : {}) }, nowIso());
    });
  };
  const limits = aiLimits();
  const month = monthKey();
  if (!(await reserveMonthly(uid, month, limits.month))) {
    await systemNote("q_" + id, "הגעתם למכסת ההודעות למלווה לחודש. אפשר לבקש מענה מהצוות, והוא אינו מוגבל.");
    return { replay: false, aiDelivered: false, aiSkipped: "quota" };
  }
  if (!(await reserveUsage(uid, date, "clubCoachAi", 1, dailyLimit(uid)))) {
    await releaseMonthly(uid, month);
    await systemNote("q_" + id, "הגעת למגבלת ההודעות היומית של המלווה האישי. אפשר לבקש מענה מהצוות, או לנסות שוב מחר.");
    return { replay: false, aiDelivered: false, aiSkipped: "quota" };
  }
  const refundDay = makeRefund(uid, date, "clubCoachAi", 1);
  const refund = async () => { if (await refundDay()) await releaseMonthly(uid, month); };
  let out;
  let gotPersonal = false;
  let degraded: Degraded = null;
  let stage = "setup";
  const startedAt = Date.now();
  try {
    const picked = await pickProvider(consent ? provider : new LocalCoachingAi(), new LocalCoachingAi());
    degraded = picked.degraded;
    stage = "load";
    const [sources, hist, personal] = await Promise.all([sourcesFor(uid, adminFlag), listMessages(uid, CONTEXT_SIZE), picked.provider.name === "local" ? null : loadPersonalContext(uid)]);
    const history = hist.filter((m) => m.author === "member" || m.author === "ai").slice(-10).map((m) => ({ role: m.author === "ai" ? ("assistant" as const) : ("member" as const), text: m.text }));
    gotPersonal = !!personal;
    const stillAllowed = picked.provider.name === "local" || (await hasChatConsent(uid));
    const used = stillAllowed ? picked.provider : new LocalCoachingAi();
    stage = "model";
    out = await withTimeout(used.reply({ text, history, sources, ...(risk.referral ? { referral: true } : {}), ...(personal && stillAllowed ? { personal } : {}) }), timeoutMs);
    if (used.name !== "local" && !(await hasChatConsent(uid))) { out = await new LocalCoachingAi().reply({ text, history, sources }); gotPersonal = false; }
    stage = "check";
    // The model's own risk flag is only measured: on its own it replaced ordinary success reports with a refusal.
    // It stands in only when the classifier failed, so that a risk message is not coached during an outage.
    const blocked = unsafeReply(out.text);
    if (blocked || out.risk) void logSafety({ outputBlocked: blocked, modelRisk: !!out.risk });
    if (blocked) { out = { text: T.blocked, sourceIds: [], ...(out.diag ? { diag: out.diag } : {}) }; gotPersonal = false; }
    else if (out.risk && !risk.checked) { out = { text: T.unavailable, sourceIds: [], diag: `classifier: ${risk.failure} · reply model flagged risk` }; gotPersonal = false; }
    else if (risk.referral && !REFERS.test(out.text)) out = { ...out, text: `${out.text}\n\n${T.referral}` };
  } catch (e) {
    const diag = logReplyFailure(e, stage, Date.now() - startedAt);
    await refund();
    await systemNote("e_" + id, risk.referral ? T.medicalRoutine : T.unavailable, diag);
    return { replay: false, aiDelivered: false, aiSkipped: "error" };
  }
  const delivered = await db.runTransaction(async (tx) => {
    const aid = "a_" + id;
    const [ex, ts] = [await tx.get(msgRef(uid, aid)), await tx.get(threadRef(uid))];
    if (ex.exists) return true; // already delivered by an earlier attempt: never twice
    const t = ts.exists ? (ts.data() as Thread) : fresh(nowIso());
    if (t.mode !== "ai" || t.epoch !== started.epoch) return false; // staff took over (or the member asked for a human) meanwhile
    const prev = await readMirror(tx, uid);
    const now = nowIso();
    writeMsg(tx, uid, t, aid, { author: "ai", text: out.text, sourceIds: out.sourceIds, contextUsed: gotPersonal && out.usedPersonal === true, ...(out.diag ? { diag: out.diag } : {}) }, now);
    writeMirror(tx, uid, t, prev, { lastMessageAt: now });
    return true;
  });
  if (!delivered) await refund();
  return { replay: false, aiDelivered: delivered, ...(delivered ? {} : { aiSkipped: "superseded" as const }), ...(degraded ? { aiDegraded: degraded } : {}) };
}

/** Code patterns only: a retry must be fast and must not depend on a model. */
async function recoverSafetyReply(uid: string, id: string, text: string, now: string): Promise<boolean> {
  const answered = await Promise.all(["sf_", "a_", "e_", "q_"].map((p) => msgRef(uid, p + id).get()));
  if (answered.some((d) => d.exists)) return false;
  const findings = detectRisk(text);
  if (!findings.length) return false;
  const ts = await threadRef(uid).get();
  const prior = ts.exists ? ((ts.data() as Thread).safety ?? null) : null;
  const decision = decide({ text, findings, prior, checked: true, now });
  if (!decision.reply) return false;
  await sendSafetyReply(uid, "sf_" + id, decision);
  return true;
}

/** Stores a fixed safety reply and the flag. Immediate danger also hands the conversation to staff. */
async function sendSafetyReply(uid: string, msgId: string, d: { reply: string | null; state: SafetyState | null; alert: boolean; escalate: boolean; frame?: boolean; askedMedical?: boolean }, diag?: string) {
  const db = admin.firestore();
  const flagged = d.alert || d.escalate;
  await db.runTransaction(async (tx) => {
    const ex = await tx.get(msgRef(uid, msgId)); if (ex.exists) return;
    const ts = await tx.get(threadRef(uid));
    const at = nowIso();
    const t = ts.exists ? (ts.data() as Thread) : fresh(at);
    const prev = await readMirror(tx, uid);
    if (d.state) t.safety = d.state;
    t.askedMedical = !!d.askedMedical;
    if (d.escalate && t.mode === "ai") { t.mode = "waiting"; t.requestedAt = at; t.epoch += 1; }
    writeMsg(tx, uid, t, msgId, { author: "ai", text: flagged ? `${d.reply}\n\n${T.staffFlagged}` : d.reply!, safety: !!d.frame, ...(diag ? { diag } : {}) }, at);
    writeMirror(tx, uid, t, prev, { lastMessageAt: at, ...(d.state ? { awaitingStaff: true } : {}) });
  });
  if (d.alert && d.state) await alertStaff(`${uid}_${Date.parse(d.state.since)}_${d.state.level}`).catch((e) => console.error("safety alert error", e instanceof Error ? e.message : "unknown"));
}

/** Staff only: removes the safety flag (resolved or a false detection). */
export async function clearSafety(uid: string, by: string): Promise<boolean> {
  getAdminApp();
  return admin.firestore().runTransaction(async (tx) => {
    const ts = await tx.get(threadRef(uid));
    if (!ts.exists) return false;
    const t = ts.data() as Thread;
    if (!t.safety) return false;
    const prev = await readMirror(tx, uid);
    const at = nowIso();
    t.safety = null; t.safetyClearedSeq = t.seq; t.safetyClearedBy = by; t.safetyClearedAt = at;
    writeMsg(tx, uid, t, "s_" + t.seq + "_cleared", { author: "system", text: T.reviewed }, at);
    writeMirror(tx, uid, t, prev, {});
    return true;
  });
}

export type Transition = "request_human" | "cancel_human" | "takeover" | "release";
/** Applies a state change atomically. Returns the new thread or a conflict code. Same target state = no-op (idempotent). */
export async function transition(uid: string, action: Transition, actor: { uid: string; name: string | null } | null): Promise<{ ok: true; thread: Thread; changed: boolean } | { ok: false; code: "invalid_state" | "already_taken" }> {
  getAdminApp();
  const db = admin.firestore();
  return db.runTransaction(async (tx) => {
    const ts = await tx.get(threadRef(uid));
    const at = nowIso();
    const t = ts.exists ? (ts.data() as Thread) : fresh(at);
    const prev = await readMirror(tx, uid);
    const sys = (text: string) => writeMsg(tx, uid, t, "s_" + t.seq + "_" + t.epoch + "_" + action, { author: "system", text }, at);
    const bump = () => { t.epoch += 1; t.updatedAt = at; };
    let changed = true;
    if (action === "request_human") {
      if (t.mode === "ai") { t.mode = "waiting"; t.requestedAt = at; bump(); sys("הבקשה למענה מהצוות נרשמה. מישהו מהצוות יענה כאן."); }
      else if (t.mode === "waiting" || t.mode === "human") changed = false;
    } else if (action === "cancel_human") {
      // An emergency flag keeps the request open: only staff may close it.
      if (t.safety?.level === "immediate") return { ok: false as const, code: "invalid_state" as const };
      if (t.mode === "waiting") { t.mode = "ai"; t.requestedAt = null; bump(); sys("הבקשה בוטלה. חזרה למלווה האישי."); }
      else if (t.mode === "ai") changed = false; else return { ok: false as const, code: "invalid_state" as const };
    } else if (action === "takeover") {
      if (t.mode === "human") { if (t.assignedTo === actor!.uid) changed = false; else return { ok: false as const, code: "already_taken" as const }; }
      else { t.mode = "human"; t.assignedTo = actor!.uid; t.assignedName = actor!.name ?? "הצוות"; bump(); sys(actor!.name ? `השיחה הועברה לטיפול ${actor!.name} מהצוות.` : "השיחה הועברה לטיפול הצוות."); }
    } else if (action === "release") {
      if (t.mode === "human") { t.mode = "ai"; t.assignedTo = null; t.assignedName = null; t.requestedAt = null; if (t.safety) { t.safetyClearedSeq = t.seq; t.safetyClearedBy = actor!.uid; t.safetyClearedAt = at; } t.safety = null; bump(); sys("השיחה חזרה למלווה האישי."); }
      else changed = false;
    }
    if (changed) { tx.set(threadRef(uid), t); writeMirror(tx, uid, t, prev, action === "release" || action === "cancel_human" ? { awaitingStaff: false } : action === "request_human" ? { awaitingStaff: true } : {}); }
    return { ok: true as const, thread: t, changed };
  });
}

/** A staff message is allowed only while this admin holds the conversation. */
export async function staffMessage(uid: string, actor: { uid: string; name: string | null }, text: string, clientId: string | null): Promise<{ ok: true; replay: boolean } | { ok: false; code: "not_assigned" }> {
  getAdminApp();
  const db = admin.firestore();
  const id = clientId ? cid(actor.uid + ":" + uid, clientId) : "m_" + randomUUID().replace(/-/g, "");
  const res = await db.runTransaction(async (tx) => {
    const ts = await tx.get(threadRef(uid));
    const t = ts.exists ? (ts.data() as Thread) : null;
    if (!t || t.mode !== "human" || t.assignedTo !== actor.uid) return { ok: false as const, code: "not_assigned" as const };
    if ((await tx.get(msgRef(uid, id))).exists) return { ok: true as const, replay: true };
    const prev = await readMirror(tx, uid);
    const at = nowIso();
    writeMsg(tx, uid, t, id, { author: "staff", text, by: actor.name ?? "הצוות" }, at);
    writeMirror(tx, uid, t, prev, { lastMessageAt: at, awaitingStaff: false });
    return { ok: true as const, replay: false };
  });
  // In-app update for the member (fixed text, no message content). A failure here must never undo or hide the reply itself.
  if (res.ok && !res.replay) await notifyCoachReply(uid).catch((e) => console.error("inbox notify failed", e instanceof Error ? e.message : "unknown"));
  return res;
}

/** Admin list: status only (no message text). Waiting first (oldest request first), then conversations awaiting staff, then the rest. */
export async function adminList(since?: string) {
  getAdminApp();
  // The next poll asks for changes from a minute before this query, so a write that commits late is not missed.
  const cursor = new Date(Date.now() - LIST_OVERLAP_MS).toISOString();
  const all = admin.firestore().collection("clubCoaching");
  const snap = await (since ? all.where("updatedAt", ">=", since).orderBy("updatedAt", "asc") : all).limit(1000).get();
  const items = snap.docs.map((d) => { const m = d.data() as any; return { uid: d.id, displayName: m.displayName ?? null, mode: m.mode as Mode, requestedAt: m.requestedAt ?? null, assignedName: m.assignedName ?? null, awaitingStaff: !!m.awaitingStaff, lastMessageAt: m.lastMessageAt ?? null, safety: (m.safety ?? null) as "immediate" | "check" | null }; });
  const rank = (x: { mode: Mode; awaitingStaff: boolean }) => (x.mode === "waiting" ? 0 : x.mode === "human" && x.awaitingStaff ? 1 : x.mode === "human" ? 2 : 3);
  const urgent = (x: { safety: string | null }) => (x.safety === "immediate" ? 0 : x.safety === "check" ? 1 : 2);
  items.sort((a, b) => urgent(a) - urgent(b) || rank(a) - rank(b) || (rank(a) === 0 ? String(a.requestedAt).localeCompare(String(b.requestedAt)) : String(b.lastMessageAt).localeCompare(String(a.lastMessageAt))));
  if (since) return { items, partial: true, cursor };
  return { items, partial: false, cursor, summary: { waiting: items.filter((x) => x.mode === "waiting").length, human: items.filter((x) => x.mode === "human").length, ai: items.filter((x) => x.mode === "ai").length } };
}
const adminView = (uid: string, t: Thread, viewer?: string) => ({ ...threadPub(t), assignedToMe: !!viewer && t.assignedTo === viewer, safety: t.safety?.level ?? null, safetyCategories: t.safety?.categories ?? [] });
export async function adminThread(uid: string, viewer?: string) {
  const [t, name] = await Promise.all([readThread(uid), displayName(uid)]);
  return { uid, displayName: name, thread: adminView(uid, t, viewer), ...(await messagesFor(uid, t, {}, true)) };
}
/** Poll or older page of one conversation: the name is already on the screen, so it is not read again. Null when there is no conversation. */
export async function adminThreadPage(uid: string, viewer: string, cur: MsgCursor) {
  const s = await threadRef(uid).get();
  if (!s.exists) return null;
  const t = s.data() as Thread;
  return { uid, thread: adminView(uid, t, viewer), ...(await messagesFor(uid, t, cur, true)) };
}

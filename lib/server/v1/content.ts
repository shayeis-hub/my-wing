import { oncePerRequest } from "@/lib/server/v1/requestCache";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { membershipAccess, type MembershipDoc } from "@/lib/server/v1/membership";
import { signPath } from "@/lib/server/media";

/**
 * Derech Keva content module (CMS + member library), server side.
 *
 * Collections (all server-only: no Firestore client rule matches them, so no rules deploy is needed):
 *   contentItems/{id}          working copy (drafts, pending changes, archive). Admin only.
 *   contentPublished/{id}      immutable snapshot taken at publish time. The ONLY thing members can read.
 *   users/{uid}/courseProgress/{courseId}   personal progress, ids only, owner only via the API.
 *   users/{uid}/clubMembership/main         stand-in membership grant (see below).
 *   users/{uid}/clubPurchases/{contentId}   stand-in purchase grant (see below).
 *
 * Authorization is decided here, never in the client:
 *   admin  = users/{uid}.role === "admin" (that field is writable by the Admin SDK only, see firestore.rules).
 *   access = "חינם": any signed-in user; "חברים": active membership grant; "רכישה נפרדת": purchase grant.
 * The membership/purchase grants are TEMPORARY content-module records written only by an admin
 * (POST /api/v1/admin/grants) because the entitlements contract is still SHADOW mode and no billing exists.
 * When the contract is activated (separate approval) canAccess() is the single place to switch.
 */

export const KINDS = ["מאמר", "קורס", "הקלטה", "מדריך", "מתכון", "ספר"] as const;
export const TOPICS = ["הרגלים", "תזונה", "תנועה", "שינה", "התמדה", "אחר"] as const;
export const ACCESS = ["חברים", "חינם", "רכישה נפרדת"] as const;
export const STATUSES = ["טיוטה", "פורסם", "ארכיון"] as const;
export const BOOK_HOSTS = ["bookpod.co.il"] as const;
export const BOOK_MAX_PRICE = 10000;
export const COVER_URL_TTL_SECONDS = 3600;
export const LIMITS = { discountCode: 40, title: 120, summary: 280, body: 20000, source: 300, lessons: 60, minutes: 600, url: 1000, totalBody: 300000 };

export type Lesson = { id: string; title: string; summary: string; body: string; mediaKind: "" | "video" | "audio"; mediaUrl: string; minutes: number };
export type Book = { buyUrl: string; price: number; discountCode: string };
export type ContentFields = {
  title: string; kind: (typeof KINDS)[number]; topic: (typeof TOPICS)[number]; access: (typeof ACCESS)[number];
  price: number; summary: string; body: string; source: string; lessonItems: Lesson[]; book?: Book;
};

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
const SAFE_URL = /^https?:\/\/[^\s<>"']{1,1000}$/i;
const DISCOUNT_CODE = /^[A-Za-z0-9_\-\u05D0-\u05EA]{1,40}$/;
const hostAllowed = (h: string) => BOOK_HOSTS.some((a) => h === a || h.endsWith("." + a));

/** The external buy link: https only, no credentials, one approved seller host. Empty is allowed for drafts. */
export function parseBuyUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "") return "";
  if (s.length > LIMITS.url || /\s/.test(s)) return null;
  let u: URL; try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || !hostAllowed(u.hostname.toLowerCase())) return null;
  return u.toString();
}

export function parseBook(raw: any): { ok: true; v: Book } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, v: { buyUrl: "", price: 0, discountCode: "" } };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "book" };
  const buyUrl = parseBuyUrl(raw.buyUrl ?? ""); if (buyUrl === null) return { ok: false, reason: "book.buyUrl" };
  const price = raw.price === undefined || raw.price === null || raw.price === "" ? 0 : Number(raw.price);
  if (!Number.isFinite(price) || price < 0 || price > BOOK_MAX_PRICE || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) return { ok: false, reason: "book.price" };
  const code = typeof (raw.discountCode ?? "") === "string" ? String(raw.discountCode ?? "").trim() : null;
  if (code === null || (code !== "" && !DISCOUNT_CODE.test(code))) return { ok: false, reason: "book.discountCode" };
  return { ok: true, v: { buyUrl, price: Math.round(price * 100) / 100, discountCode: code } };
}

const LESSON_ID = /^[A-Za-z0-9_-]{1,40}$/;

export function parseLesson(raw: any, i: number): { ok: true; v: Lesson } | { ok: false; reason: string } {
  const n = i + 1;
  if (!raw || typeof raw !== "object") return { ok: false, reason: `lesson ${n}` };
  const id = typeof raw.id === "string" && LESSON_ID.test(raw.id) ? raw.id : null;
  if (!id) return { ok: false, reason: `lesson ${n} id` };
  const title = str(raw.title, LIMITS.title)?.trim();
  if (!title) return { ok: false, reason: `lesson ${n} title` };
  const summary = str(raw.summary ?? "", LIMITS.summary); if (summary === null) return { ok: false, reason: `lesson ${n} summary` };
  const body = str(raw.body ?? "", LIMITS.body); if (body === null) return { ok: false, reason: `lesson ${n} body` };
  const mediaUrl = typeof (raw.mediaUrl ?? "") === "string" ? String(raw.mediaUrl ?? "").trim() : null;
  if (mediaUrl === null || (mediaUrl !== "" && !SAFE_URL.test(mediaUrl))) return { ok: false, reason: `lesson ${n} mediaUrl` };
  const mk = raw.mediaKind ?? "";
  if (mk !== "" && mk !== "video" && mk !== "audio") return { ok: false, reason: `lesson ${n} mediaKind` };
  const minutes = raw.minutes === undefined || raw.minutes === "" ? 0 : Number(raw.minutes);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > LIMITS.minutes) return { ok: false, reason: `lesson ${n} minutes` };
  return { ok: true, v: { id, title, summary: summary.trim(), body, mediaKind: mediaUrl ? (mk || "video") : "", mediaUrl, minutes: Math.round(minutes) } };
}

/** Whitelist + validate the editable fields. Unknown fields are dropped, never stored. */
export function parseContent(raw: any): { ok: true; v: ContentFields } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "body" };
  const title = str(raw.title, LIMITS.title)?.trim(); if (!title) return { ok: false, reason: "title" };
  const kind = oneOf(raw.kind ?? "מאמר", KINDS); if (!kind) return { ok: false, reason: "kind" };
  const topic = oneOf(raw.topic ?? "הרגלים", TOPICS); if (!topic) return { ok: false, reason: "topic" };
  const isBook = kind === "ספר";
  const access = isBook ? "חינם" : oneOf(raw.access ?? "חברים", ACCESS); if (!access) return { ok: false, reason: "access" };
  const price = isBook || raw.price === undefined || raw.price === "" ? 0 : Number(raw.price);
  if (!Number.isFinite(price) || price < 0 || price > 100000) return { ok: false, reason: "price" };
  if (access === "רכישה נפרדת" && !(price > 0)) return { ok: false, reason: "price required for paid access" };
  const summary = str(raw.summary ?? "", LIMITS.summary); if (summary === null) return { ok: false, reason: "summary" };
  const body = str(raw.body ?? "", LIMITS.body); if (body === null) return { ok: false, reason: "body too long" };
  const source = str(raw.source ?? "", LIMITS.source); if (source === null) return { ok: false, reason: "source" };
  if (!isBook && raw.book !== undefined && raw.book !== null) return { ok: false, reason: "book only for books" };
  const book = isBook ? parseBook(raw.book) : null; if (book && !book.ok) return book;
  const rawLessons = raw.lessonItems ?? [];
  if (!Array.isArray(rawLessons) || rawLessons.length > LIMITS.lessons) return { ok: false, reason: "lessonItems" };
  if (kind !== "קורס" && rawLessons.length) return { ok: false, reason: "lessons only for courses" };
  const lessonItems: Lesson[] = [];
  const seen = new Set<string>();
  let total = body.length;
  for (let i = 0; i < rawLessons.length; i++) {
    const p = parseLesson(rawLessons[i], i);
    if (!p.ok) return p;
    if (seen.has(p.v.id)) return { ok: false, reason: `lesson ${i + 1} duplicate id` };
    seen.add(p.v.id); total += p.v.body.length + p.v.summary.length; lessonItems.push(p.v);
  }
  if (total > LIMITS.totalBody) return { ok: false, reason: "content too large" };
  return { ok: true, v: { title, kind, topic, access, price, summary: summary.trim(), body, source, lessonItems, ...(book && book.ok ? { book: book.v } : {}) } };
}

/** Extra rules that apply only when publishing (members must never see an empty page). */
export function publishProblem(c: ContentFields): string | null {
  if (!c.summary.trim()) return "summary required to publish";
  if (c.kind === "ספר") {
    if (!c.book?.buyUrl) return "a book needs a buy link to publish";
    if (!(c.book.price > 0)) return "a book needs a price to publish";
  }
  if (c.kind === "קורס") return c.lessonItems.length ? null : "a course needs at least one lesson to publish";
  return c.body.trim() ? null : "body required to publish";
}

export const itemRef = (id: string) => { getAdminApp(); return admin.firestore().doc(`contentItems/${id}`); };
export const publishedRef = (id: string) => { getAdminApp(); return admin.firestore().doc(`contentPublished/${id}`); };
const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const validId = (id: string) => ID.test(id);

export async function isAdminUid(uid: string): Promise<boolean> {
  getAdminApp();
  const s = await admin.firestore().doc(`users/${uid}`).get();
  return s.exists && (s.data() as { role?: string }).role === "admin";
}

/** One definition of "an active membership grant", used by canAccess and by the admin roster. */
export function membershipGrantActive(d: MembershipDoc | undefined, nowMs: number): boolean {
  return membershipAccess(d, nowMs).active;
}

async function membershipDoc(uid: string): Promise<MembershipDoc | undefined> {
  const s = await admin.firestore().doc(`users/${uid}/clubMembership/main`).get();
  return s.exists ? (s.data() as MembershipDoc) : undefined;
}
async function membershipActive(uid: string, nowMs: number): Promise<boolean> {
  return membershipGrantActive(await oncePerRequest(`membership:${uid}`, () => membershipDoc(uid)), nowMs);
}

export const MEMBER_ROSTER_LIMIT = 1000;
/**
 * Uids of members with an ACTIVE membership grant, read only from the membership grant documents themselves
 * (collection group "clubMembership", no filter, so no index is needed; bounded by MEMBER_ROSTER_LIMIT).
 * It never lists the users collection. When the real entitlements contract replaces the stand-in grant, this is
 * the one function to re-point (same source as membershipActive above).
 */
export async function listActiveMemberUids(nowMs = Date.now()): Promise<{ uids: string[]; truncated: boolean }> {
  getAdminApp();
  const snap = await admin.firestore().collectionGroup("clubMembership").limit(MEMBER_ROSTER_LIMIT + 1).get();
  const uids: string[] = [];
  for (const d of snap.docs.slice(0, MEMBER_ROSTER_LIMIT)) {
    const m = /^users\/([^/]+)\/clubMembership\/main$/.exec(d.ref.path);
    if (m && membershipGrantActive(d.data() as any, nowMs)) uids.push(m[1]);
  }
  return { uids, truncated: snap.docs.length > MEMBER_ROSTER_LIMIT };
}

/** The single authorization decision for reading a PUBLISHED item. Deny by default. */
export async function canAccess(uid: string, adminFlag: boolean, item: { id: string; access: string }, nowMs = Date.now()): Promise<boolean> {
  if (adminFlag) return true;
  getAdminApp();
  if (item.access === "חינם") return true;
  if (item.access === "חברים") return membershipActive(uid, nowMs);
  if (item.access === "רכישה נפרדת") return (await admin.firestore().doc(`users/${uid}/clubPurchases/${item.id}`).get()).exists;
  return false;
}

export const lessonCount = (c: { lessonItems?: Lesson[] }) => c.lessonItems?.length ?? 0;
export const totalMinutes = (c: { lessonItems?: Lesson[] }) => (c.lessonItems ?? []).reduce((n, l) => n + (l.minutes || 0), 0);
export const summaryOf = (id: string, c: any) => ({
  id, title: c.title, kind: c.kind, topic: c.topic, access: c.access, price: c.price, summary: c.summary,
  lessonCount: lessonCount(c), totalMinutes: totalMinutes(c), publishedAt: c.publishedAt ?? null,
});

/** A short-lived signed read URL for the stored cover, or "" (never throws: a missing image must not break the page). */
export async function coverUrlFor(cover: { path?: string } | null | undefined): Promise<string> {
  if (!cover?.path) return "";
  try { return (await signPath(cover.path, COVER_URL_TTL_SECONDS)).url; } catch { return ""; }
}

/** What members get: the book block carries a signed cover URL; the storage path itself is never exposed. */
export async function memberView<T extends { cover?: unknown; book?: Book }>(c: T): Promise<Omit<T, "cover">> {
  const { cover, ...rest } = c as any;
  if (rest.kind === "ספר" && rest.book) rest.book = { ...rest.book, coverUrl: await coverUrlFor(cover) };
  return rest;
}
export async function memberSummary(id: string, c: any) {
  const s: any = summaryOf(id, c);
  if (c.kind === "ספר" && c.book) s.book = { ...c.book, coverUrl: await coverUrlFor(c.cover) };
  return s;
}
export async function adminView(id: string, doc: any) {
  const { cover, ...rest } = doc;
  return { id, ...rest, coverUrl: await coverUrlFor(cover), hasCover: !!cover?.path };
}

import { fail, withAuth } from "@/lib/server/v1/http";
export function withAdmin(req: Request, fn: (uid: string, requestId: string) => Promise<Response>): Promise<Response> {
  return withAuth(req, async (uid, requestId) => {
    if (!(await isAdminUid(uid))) return fail(req, 403, "forbidden", "Admin only", requestId);
    return fn(uid, requestId);
  });
}
/**
 * The temporary membership/purchase grant endpoint exists for Staging tests only (no billing yet).
 * Default deny: it is available only on the Staging Firebase project or against the local emulator, never in Production.
 */
export const STAGING_PROJECT_ID = "wingpact-staging-9d2";
export function testGrantsAllowed(): boolean {
  if (process.env.VERCEL_ENV === "production") return false;
  if (process.env.FIRESTORE_EMULATOR_HOST) return true;
  return process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === STAGING_PROJECT_ID;
}
export const nowIso = () => new Date().toISOString();
export const audit = (db: FirebaseFirestore.Firestore, by: string, action: string, target: Record<string, unknown>, requestId: string) =>
  db.collection("contentAudit").doc().set({ by, action, target, requestId, at: nowIso() });

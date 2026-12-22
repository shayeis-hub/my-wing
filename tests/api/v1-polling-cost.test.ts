import { expect, it, vi } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string; fs: ReturnType<typeof makeFs> } = { uid: "admin1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true, reserveUsage: async () => true, makeRefund: () => async () => true }));
vi.mock("@/lib/firebase/admin", () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ displayName: "x" }) }), storage: () => ({ bucket: () => ({ file: () => ({ getSignedUrl: async () => ["u"] }) }) }) }, getAdminApp: () => {} };
});

/** Guards the read cost of the screens that refresh on their own. PRINT_READS=1 prints the whole table. */
it("a refresh costs a handful of reads, not the whole history or list", async () => {
  const reads: Record<string, number> = {};
  const print = (line: string) => { if (process.env.PRINT_READS) process.stdout.write(line); };
  const old = new Date(Date.now() - 86400_000).toISOString();
  const d = st.fs.data;
  d.set("users/admin1", { role: "admin" }); d.set("users/alice", { displayName: "alice" });
  d.set("users/alice/clubMembership/main", { status: "active", source: "grant", expiresAt: null, grantedAt: old });
  d.set("users/alice/coachingThread/main", { mode: "ai", epoch: 0, seq: 100, requestedAt: null, assignedTo: null, assignedName: null, createdAt: old, updatedAt: old });
  for (let i = 1; i <= 100; i++) d.set(`users/alice/coachingMessages/m${i}`, { seq: i, author: "member", text: "t", at: old });
  for (let i = 0; i < 100; i++) d.set(`clubCoaching/u${i}`, { displayName: "n", mode: "ai", updatedAt: old, lastMessageAt: old });
  for (let i = 0; i < 20; i++) d.set(`users/alice/clubInbox/i${i}`, { kind: "coach_reply", target: { page: "chat" }, createdAt: old, readAt: old });
  for (let i = 0; i < 30; i++) d.set(`contentPublished/c${i}`, { title: "שינה", kind: "מאמר", topic: "שינה", access: "חברים", summary: "" });

  const run = async (label: string, path: string, uid: string, query = "", params?: Record<string, string>) => {
    st.uid = uid; st.fs.stats.reads = 0;
    let r: Response;
    try {
      const m = await import(/* @vite-ignore */ path);
      r = await m.GET(new Request("http://x/api" + query), params ? { params: Promise.resolve(params) } : undefined);
    } catch (e) { throw new Error(`${label}: ${(e as Error).message}`); }
    expect(r.status, label).toBe(200);
    reads[label] = st.fs.stats.reads;
    print(`${label}\t${r.status}\t${st.fs.stats.reads}\n`);
  };
  const since = "?since=" + encodeURIComponent(new Date(Date.now() - 60_000).toISOString());
  await run("member chat full", "@/app/api/v1/me/coaching/route", "alice");
  await run("member chat poll", "@/app/api/v1/me/coaching/route", "alice", "?after=100");
  await run("inbox full", "@/app/api/v1/me/inbox/route", "alice");
  await run("inbox poll", "@/app/api/v1/me/inbox/route", "alice", since);
  await run("admin list full", "@/app/api/v1/admin/coaching/route", "admin1");
  await run("admin list poll", "@/app/api/v1/admin/coaching/route", "admin1", since);
  await run("admin thread full", "@/app/api/v1/admin/coaching/[uid]/route", "admin1", "", { uid: "alice" });
  await run("admin thread poll", "@/app/api/v1/admin/coaching/[uid]/route", "admin1", "?after=100", { uid: "alice" });
  for (const n of ["me", "content", "me/course-progress", "sessions", "challenges", "me/onboarding", "me/membership", "me/club-wing", "me/watched"]) await run("page " + n, `@/app/api/v1/${n}/route`, "alice");
  await run("member chat older page", "@/app/api/v1/me/coaching/route", "alice", "?before=71");
  const { sendMemberMessage } = await import("@/lib/server/v1/coaching");
  d.set("users/alice/coachingConsent/chat", { granted: true, version: "2026-12-22" });
  st.fs.stats.reads = 0;
  await sendMemberMessage("alice", false, "איך משפרים שינה בערב", null, undefined, undefined, null);
  print(`send message (without response view)\t-\t${st.fs.stats.reads}\n`);

  for (const poll of ["member chat poll", "inbox poll", "admin list poll", "admin thread poll"]) expect(reads[poll], poll).toBeLessThanOrEqual(4);
  expect(reads["member chat full"]).toBeLessThanOrEqual(35);
  expect(reads["page content"], "membership is read once, not per item").toBeLessThanOrEqual(33);
});

it("polling returns only new messages, older ones come by page, and a spent quota says so", async () => {
  const d = st.fs.data; st.uid = "alice";
  const { GET } = await import("@/app/api/v1/me/coaching/route");
  const get = async (q: string) => (await GET(new Request("http://x/api" + q))).json();
  const last = (await get("")).messages.at(-1).seq;
  expect((await get("?after=" + (last - 2))).messages).toHaveLength(2);
  const older = await get("?before=31");
  expect(older.messages.map((m: { seq: number }) => m.seq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  expect(older.hasMore).toBe(false);
  expect(d.size).toBeGreaterThan(0);
  const spy = vi.spyOn(st.fs, "firestore").mockImplementation(() => { throw new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const r = await GET(new Request("http://x/api"));
  expect(r.status).toBe(503);
  expect((await r.json()).code).toBe("quota_exceeded");
  spy.mockRestore(); vi.restoreAllMocks();
});

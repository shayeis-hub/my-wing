import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "admin1", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});
import { changeMembership } from "@/lib/server/v1/membership";
import { canAccess } from "@/lib/server/v1/content";

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const list = () => import("@/app/api/v1/admin/memberships/route");
const one = () => import("@/app/api/v1/admin/memberships/[uid]/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const ctx = (uid: string) => ({ params: Promise.resolve({ uid }) }) as any;
const DAY = 86400000, iso = (ms: number) => new Date(ms).toISOString();
const getList = async (uid: string | null) => { as(uid); const r = await (await list()).GET(req("GET")); return { r, j: await r.json() }; };
const getOne = async (uid: string | null, target: string) => { as(uid); const r = await (await one()).GET(req("GET"), ctx(target)); return { r, j: await r.json() }; };
const grant = async (body: any) => { as("admin1"); const r = await (await grants()).POST(req("POST", body)); return { r, j: await r.json() }; };

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  st.fs.data.set("users/admin1", { role: "admin", displayName: "מנהל" });
  for (const u of ["alice", "bob", "cara"]) st.fs.data.set(`users/${u}`, { displayName: "שם פרטי " + u, email: u + "@example.test", city: "חיפה", weightKg: 71 });
  as("admin1");
});

describe("admin only", () => {
  it("401 without a token and 403 for a member, on the list and the detail", async () => {
    await grant({ uid: "alice", type: "membership", active: true });
    for (const who of [null, "alice"]) {
      const want = who ? 403 : 401;
      expect((await getList(who)).r.status).toBe(want);
      expect((await getOne(who, "alice")).r.status).toBe(want);
    }
    expect((await getOne("bob", "alice")).r.status).toBe(403);
  });
});

describe("list", () => {
  it("shows every state, the explicit source, legacy documents, and only operational fields", async () => {
    const now = Date.now();
    await changeMembership("alice", { type: "grant", source: "payment", plan: "yearly", until: iso(now + 30 * DAY) }, "admin1");
    await changeMembership("bob", { type: "startTrial", plan: "monthly" }, "bob");
    st.fs.data.set("users/cara/clubMembership/main", { status: "active", until: null, updatedAt: "2020-01-01T00:00:00.000Z", by: "admin1" });   // legacy shape
    st.fs.data.set("users/dan/clubMembership/main", { status: "revoked" });
    const { r, j } = await getList("admin1");
    expect(r.status).toBe(200);
    const by = Object.fromEntries(j.items.map((x: any) => [x.uid, x]));
    expect(by.alice).toMatchObject({ state: "active", active: true, source: "payment", plan: "yearly", legacy: false, rev: 1 });
    expect(by.bob).toMatchObject({ state: "trialing", source: "trial", plan: "monthly", active: true });
    expect(by.cara).toMatchObject({ state: "active", source: null, legacy: true, plan: null });
    expect(by.dan).toMatchObject({ state: "revoked", active: false });
    expect(j.summary).toMatchObject({ total: 4, active: 3, trialing: 1, revoked: 1 });
    expect(Object.keys(by.alice).sort()).toEqual(["accessUntil", "active", "by", "cancelRequested", "legacy", "plan", "rev", "source", "state", "status", "trialEndsAt", "uid", "updatedAt"]);
    const blob = JSON.stringify(j);
    for (const t of ["שם פרטי", "@example.test", "חיפה", "weightKg", "city", "displayName", "email"]) expect(blob).not.toContain(t);
  });
  it("is bounded and says so when the list is partial", async () => {
    for (let i = 0; i < 1003; i++) st.fs.data.set(`users/u${i}/clubMembership/main`, { status: "active", source: "manual_grant", updatedAt: iso(i * 1000) });
    const { j } = await getList("admin1");
    expect(j.items).toHaveLength(1000); expect(j.truncated).toBe(true); expect(j.limit).toBe(1000);
  });
  it("is not truncated when it fits", async () => {
    await grant({ uid: "alice", type: "membership", active: true });
    expect((await getList("admin1")).j.truncated).toBe(false);
  });
});

describe("detail", () => {
  it("shows the state, the event history newest first, and separate purchase ids, without any profile or content data", async () => {
    st.fs.data.set("users/alice/coachingMessages/m1", { text: "שאלה פרטית 98765" });
    st.fs.data.set("users/alice/trackWeights/d1", { kg: 71.3 });
    st.fs.data.set("users/alice/clubPurchases/course-1", { grantedAt: "x", by: "admin1" });
    await grant({ uid: "alice", type: "membership", active: true, until: iso(Date.now() + 10 * DAY) });
    await grant({ uid: "alice", type: "membership", active: false });
    const { r, j } = await getOne("admin1", "alice");
    expect(r.status).toBe(200);
    expect(j.membership).toMatchObject({ uid: "alice", state: "revoked", rev: 2 });
    expect(j.events.map((e: any) => e.type)).toEqual(["revoked", "granted"]);
    expect(j.events[1]).toMatchObject({ source: "manual_grant", by: "admin1", from: "none", to: "active" });
    expect(j.purchases).toEqual({ ids: ["course-1"], truncated: false });
    const blob = JSON.stringify(j);
    for (const t of ["98765", "\"kg\"", "\"text\"", "שם פרטי", "@example.test", "חיפה"]) expect(blob).not.toContain(t);
  });
  it("a user with no membership shows none; unknown user is 404; bad uid is 400", async () => {
    expect((await getOne("admin1", "bob")).j.membership).toMatchObject({ state: "none", active: false, status: null });
    expect((await getOne("admin1", "ghost")).r.status).toBe(404);
    expect((await getOne("admin1", "a/b")).r.status).toBe(400);
    expect((await getOne("admin1", "x".repeat(200))).r.status).toBe(400);
  });
  it("is bounded: long histories are cut at 100 and flagged", async () => {
    for (let i = 101; i <= 205; i++) st.fs.data.set(`users/alice/membershipEvents/e${String(i).padStart(6, "0")}`, { rev: i, type: "granted", at: iso(i), by: "admin1", source: "manual_grant", plan: null, from: "none", to: "active", until: null });
    const { j } = await getOne("admin1", "alice");
    expect(j.events).toHaveLength(100); expect(j.eventsTruncated).toBe(true); expect(j.events[0].rev).toBe(205);
  });
});

describe("granting through the existing /admin/grants", () => {
  it("manual grant, gift and revoke work and appear in the history; a payment source is refused", async () => {
    expect((await grant({ uid: "alice", type: "membership", active: true, until: iso(Date.now() + DAY) })).r.status).toBe(200);
    expect((await grant({ uid: "bob", type: "membership", active: true, source: "gift", plan: "yearly", until: iso(Date.now() + 30 * DAY) })).r.status).toBe(200);
    expect((await grant({ uid: "cara", type: "membership", active: true, source: "payment", until: iso(Date.now() + DAY) })).r.status).toBe(400);
    expect((await grant({ uid: "cara", type: "membership", active: true, source: "trial" })).r.status).toBe(400);
    expect((await getOne("admin1", "bob")).j.membership).toMatchObject({ source: "gift", plan: "yearly", state: "active" });
    expect((await getOne("admin1", "cara")).j.membership.state).toBe("none");
    expect((await grant({ uid: "alice", type: "membership", active: false })).r.status).toBe(200);
    expect((await getOne("admin1", "alice")).j.events.map((e: any) => e.type)).toEqual(["revoked", "granted"]);
  });
  it("revoking a membership never changes or deletes separately bought items", async () => {
    st.fs.data.set("users/alice/clubPurchases/course-1", { grantedAt: "2026-01-01T00:00:00.000Z", by: "admin1" });
    const before = JSON.stringify(st.fs.data.get("users/alice/clubPurchases/course-1"));
    await grant({ uid: "alice", type: "membership", active: true });
    await grant({ uid: "alice", type: "membership", active: false });
    expect(JSON.stringify(st.fs.data.get("users/alice/clubPurchases/course-1"))).toBe(before);
    expect(await canAccess("alice", false, { id: "course-1", access: "רכישה נפרדת" })).toBe(true);
    expect(await canAccess("alice", false, { id: "m", access: "חברים" })).toBe(false);
  });
  it("grants stay blocked in Production, while the read-only views keep working", async () => {
    await grant({ uid: "alice", type: "membership", active: true });
    process.env.VERCEL_ENV = "production";
    expect((await grant({ uid: "bob", type: "membership", active: true })).r.status).toBe(404);
    expect((await getList("admin1")).r.status).toBe(200);
    expect((await getOne("admin1", "alice")).r.status).toBe(200);
    expect((await getList("alice")).r.status).toBe(403);
  });
  it("the target uid must exist and the body is validated by the server, not trusted", async () => {
    expect((await grant({ uid: "ghost", type: "membership", active: true })).r.status).toBe(404);
    expect((await grant({ uid: "alice", type: "membership", active: "yes" })).r.status).toBe(400);
    expect((await grant({ uid: "alice", type: "membership", active: true, plan: "weekly" })).r.status).toBe(400);
    expect((await grant({ uid: "../x", type: "membership", active: true })).r.status).toBe(400);
  });
});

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

const req = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const ctx = (o: Record<string, string>) => ({ params: Promise.resolve(o) }) as any;

const adminList = () => import("@/app/api/v1/admin/content/route");
const adminItem = () => import("@/app/api/v1/admin/content/[id]/route");
const adminStatus = () => import("@/app/api/v1/admin/content/[id]/status/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const memberList = () => import("@/app/api/v1/content/route");
const memberItem = () => import("@/app/api/v1/content/[id]/route");
const progressAll = () => import("@/app/api/v1/me/course-progress/route");
const progressOne = () => import("@/app/api/v1/me/course-progress/[courseId]/route");

const article = (o: any = {}) => ({ title: "מאמר", kind: "מאמר", topic: "שינה", access: "חברים", summary: "תקציר", body: "## שלום\n\nגוף", ...o });
const lesson = (id: string, o: any = {}) => ({ id, title: "שיעור " + id, summary: "", body: "תוכן", mediaKind: "", mediaUrl: "", minutes: 5, ...o });
const course = (o: any = {}) => article({ kind: "קורס", body: "", lessonItems: [lesson("a"), lesson("b"), lesson("c")], ...o });

async function create(body: any) { as("admin1"); const { POST } = await adminList(); const r = await POST(req("POST", body)); return { r, j: await r.json() }; }
async function publish(id: string, revision: number) { as("admin1"); const { POST } = await adminStatus(); const r = await POST(req("POST", { action: "publish", revision }), ctx({ id })); return { r, j: await r.json() }; }
const grantMember = async (uid: string, active = true, until?: string) => { as("admin1"); const { POST } = await grants(); return POST(req("POST", { uid, type: "membership", active, until })); };

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs();
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role } : {});
  as("admin1");
});

describe("admin endpoints are admin-only", () => {
  it("401 without a token, 403 for a normal user, on every admin route", async () => {
    for (const who of [null, "alice"]) {
      as(who);
      const l = await adminList();
      expect((await l.GET(req("GET"))).status).toBe(who ? 403 : 401);
      expect((await l.POST(req("POST", article()))).status).toBe(who ? 403 : 401);
      const i = await adminItem();
      expect((await i.GET(req("GET"), ctx({ id: "x" }))).status).toBe(who ? 403 : 401);
      expect((await i.PUT(req("PUT", { revision: 1, ...article() }), ctx({ id: "x" }))).status).toBe(who ? 403 : 401);
      const s = await adminStatus();
      expect((await s.POST(req("POST", { action: "publish", revision: 1 }), ctx({ id: "x" }))).status).toBe(who ? 403 : 401);
      const g = await grants();
      expect((await g.POST(req("POST", { uid: "alice", type: "membership", active: true }))).status).toBe(who ? 403 : 401);
    }
    expect([...st.fs.data.keys()].some((k) => k.startsWith("contentItems/"))).toBe(false);
  });
  it("a user cannot make themselves admin through a request field", async () => {
    as("alice");
    const { POST } = await adminList();
    expect((await POST(req("POST", { ...article(), role: "admin" }))).status).toBe(403);
  });
});

describe("drafts and published versions are stored separately", () => {
  it("create -> draft only; members see nothing until publish; edits stay pending; republish updates; archive removes", async () => {
    const { r, j } = await create(article());
    expect(r.status).toBe(201);
    const id = j.id;
    expect(st.fs.data.has(`contentPublished/${id}`)).toBe(false);
    await grantMember("alice");
    as("alice");
    const ml = await memberList();
    expect((await (await ml.GET(req("GET"))).json()).items).toHaveLength(0);
    expect((await (await memberItem()).GET(req("GET"), ctx({ id }))).status).toBe(404); // draft: not readable

    const p1 = await publish(id, j.revision);
    expect(p1.r.status).toBe(200);
    as("alice");
    expect((await (await ml.GET(req("GET"))).json()).items.map((x: any) => x.id)).toEqual([id]);
    const full = await (await (await memberItem()).GET(req("GET"), ctx({ id }))).json();
    expect(full.title).toBe("מאמר");

    // edit working copy: members keep seeing the published snapshot
    as("admin1");
    const put = await (await adminItem()).PUT(req("PUT", { ...article({ title: "כותרת חדשה" }), revision: p1.j.revision }), ctx({ id }));
    const pj = await put.json();
    expect(put.status).toBe(200); expect(pj.pendingChanges).toBe(true);
    as("alice");
    expect((await (await (await memberItem()).GET(req("GET"), ctx({ id }))).json()).title).toBe("מאמר");
    const p2 = await publish(id, pj.revision);
    as("alice");
    expect((await (await (await memberItem()).GET(req("GET"), ctx({ id }))).json()).title).toBe("כותרת חדשה");

    as("admin1");
    const a = await (await adminStatus()).POST(req("POST", { action: "archive", revision: p2.j.revision }), ctx({ id }));
    expect((await a.json()).status).toBe("ארכיון");
    expect(st.fs.data.has(`contentPublished/${id}`)).toBe(false);
    as("alice");
    expect((await (await memberItem()).GET(req("GET"), ctx({ id }))).status).toBe(404);
  });
  it("revision conflicts return 409 and change nothing", async () => {
    const { j } = await create(article());
    as("admin1");
    const put = await (await adminItem()).PUT(req("PUT", { ...article({ title: "x" }), revision: 99 }), ctx({ id: j.id }));
    expect(put.status).toBe(409);
    const st2 = await (await adminStatus()).POST(req("POST", { action: "publish", revision: 99 }), ctx({ id: j.id }));
    expect(st2.status).toBe(409);
    expect(st.fs.data.get(`contentItems/${j.id}`).title).toBe("מאמר");
  });
  it("publishing needs summary and body (course: a lesson); drafts only need a title", async () => {
    const empty = await create(article({ summary: "" }));
    expect(empty.r.status).toBe(201);
    expect((await publish(empty.j.id, empty.j.revision)).r.status).toBe(422);
    const noLessons = await create(course({ lessonItems: [] }));
    expect((await publish(noLessons.j.id, noLessons.j.revision)).r.status).toBe(422);
    const bad = await create(article({ title: "  " }));
    expect(bad.r.status).toBe(400);
  });
  it("input validation: unsafe media url, unknown kind, lessons on a non-course, duplicate lesson ids, unknown fields dropped", async () => {
    expect((await create(course({ lessonItems: [lesson("a", { mediaUrl: "javascript:alert(1)" })] }))).r.status).toBe(400);
    expect((await create(article({ kind: "x" }))).r.status).toBe(400);
    expect((await create(article({ lessonItems: [lesson("a")] }))).r.status).toBe(400);
    expect((await create(course({ lessonItems: [lesson("a"), lesson("a")] }))).r.status).toBe(400);
    expect((await create(article({ access: "רכישה נפרדת", price: 0 }))).r.status).toBe(400);
    const ok = await create(article({ evil: "<script>", status: "פורסם", revision: 50 }));
    expect(ok.r.status).toBe(201);
    const stored = st.fs.data.get(`contentItems/${ok.j.id}`);
    expect(stored.evil).toBeUndefined(); expect(stored.status).toBe("טיוטה"); expect(stored.revision).toBe(1);
  });
});

describe("member access is enforced on the server", () => {
  const publishAs = async (body: any) => { const c = await create(body); expect(c.r.status).toBe(201); const p = await publish(c.j.id, c.j.revision); expect(p.r.status).toBe(200); return c.j.id as string; };
  it("חינם: any signed-in user; חברים: needs an active membership; admin sees all; users without a token get 401", async () => {
    const free = await publishAs(article({ access: "חינם", title: "חינמי" }));
    const members = await publishAs(article({ access: "חברים", title: "לחברים" }));
    const item = (await memberItem()).GET, list = (await memberList()).GET;
    as("bob");
    expect((await (await list(req("GET"))).json()).items.map((x: any) => x.id)).toEqual([free]);
    expect((await item(req("GET"), ctx({ id: members }))).status).toBe(404);
    await grantMember("bob");
    as("bob");
    expect((await (await list(req("GET"))).json()).items).toHaveLength(2);
    expect((await item(req("GET"), ctx({ id: members }))).status).toBe(200);
    await grantMember("bob", false);
    as("bob");
    expect((await item(req("GET"), ctx({ id: members }))).status).toBe(404);   // revocation is immediate
    await grantMember("bob", true, "2000-01-01T00:00:00Z");
    as("bob");
    expect((await item(req("GET"), ctx({ id: members }))).status).toBe(404);   // expired
    as("admin1");
    expect((await item(req("GET"), ctx({ id: members }))).status).toBe(200);
    as(null);
    expect((await list(req("GET"))).status).toBe(401);
    expect((await item(req("GET"), ctx({ id: free }))).status).toBe(401);
  });
  it("רכישה נפרדת: hidden without a purchase, readable with it, hidden again when revoked; membership alone is not enough", async () => {
    const paid = await publishAs(course({ access: "רכישה נפרדת", price: 50 }));
    await grantMember("alice");
    as("alice");
    expect((await (await memberItem()).GET(req("GET"), ctx({ id: paid }))).status).toBe(404);
    as("admin1"); const g = await grants();
    expect((await g.POST(req("POST", { uid: "alice", type: "purchase", contentId: paid, active: true }))).status).toBe(200);
    as("alice");
    expect((await (await memberItem()).GET(req("GET"), ctx({ id: paid }))).status).toBe(200);
    as("bob");
    expect((await (await memberItem()).GET(req("GET"), ctx({ id: paid }))).status).toBe(404);
    as("admin1");
    await g.POST(req("POST", { uid: "alice", type: "purchase", contentId: paid, active: false }));
    as("alice");
    expect((await (await memberItem()).GET(req("GET"), ctx({ id: paid }))).status).toBe(404);
  });
  it("unknown / malformed ids are 404, not 500", async () => {
    as("alice");
    const i = (await memberItem()).GET;
    expect((await i(req("GET"), ctx({ id: "nope" }))).status).toBe(404);
    expect((await i(req("GET"), ctx({ id: "../users/alice" }))).status).toBe(404);
  });
});

describe("personal course progress (users/{uid}/courseProgress)", () => {
  const setup = async (access = "חינם") => { const c = await create(course({ access, price: access === "רכישה נפרדת" ? 10 : 0 })); await publish(c.j.id, c.j.revision); return c.j.id as string; };
  it("saves per user, syncs (read back), keeps users apart, rejects stale revisions with the current state", async () => {
    const id = await setup();
    const put = (await progressOne()).PUT, get = (await progressOne()).GET;
    as("alice");
    let r = await put(req("PUT", { completed: ["a"], lastLessonId: "a", revision: 0 }), ctx({ courseId: id }));
    expect(r.status).toBe(200); expect((await r.json()).revision).toBe(1);
    r = await put(req("PUT", { completed: ["a", "b"], revision: 0 }), ctx({ courseId: id }));
    expect(r.status).toBe(409); expect((await r.json()).current).toMatchObject({ completed: ["a"], revision: 1 });
    r = await put(req("PUT", { completed: ["a", "b"], lastLessonId: "b", revision: 1 }), ctx({ courseId: id }));
    expect(r.status).toBe(200);
    // "another device"
    const again = await (await get(req("GET"), ctx({ courseId: id }))).json();
    expect(again).toMatchObject({ completed: ["a", "b"], lastLessonId: "b", revision: 2 });
    expect((await (await (await progressAll()).GET(req("GET"))).json()).items).toHaveLength(1);
    as("bob");
    expect((await (await get(req("GET"), ctx({ courseId: id }))).json()).completed).toEqual([]);
    expect((await (await (await progressAll()).GET(req("GET"))).json()).items).toHaveLength(0);
    expect(st.fs.data.has(`users/alice/courseProgress/${id}`)).toBe(true);
  });
  it("drops lesson ids that are not in the published course; refuses courses the caller cannot read and non-courses", async () => {
    const id = await setup();
    const put = (await progressOne()).PUT;
    as("alice");
    const r = await put(req("PUT", { completed: ["a", "ghost", "a"], revision: 0 }), ctx({ courseId: id }));
    expect((await r.json()).completed).toEqual(["a"]);
    const paid = await setup("רכישה נפרדת");
    as("alice");
    expect((await put(req("PUT", { completed: ["a"], revision: 0 }), ctx({ courseId: paid }))).status).toBe(404);
    const art = await create(article({ access: "חינם" })); await publish(art.j.id, art.j.revision);
    as("alice");
    expect((await put(req("PUT", { completed: [], revision: 0 }), ctx({ courseId: art.j.id }))).status).toBe(404);
    expect((await put(req("PUT", { completed: "x", revision: 0 }), ctx({ courseId: id }))).status).toBe(400);
    as(null);
    expect((await put(req("PUT", { completed: [], revision: 0 }), ctx({ courseId: id }))).status).toBe(401);
  });
});

describe("temporary grants are Staging-only", () => {
  const call = async () => { as("admin1"); const { POST } = await grants(); return POST(req("POST", { uid: "alice", type: "membership", active: true })); };
  it("404 on Production project, on VERCEL_ENV=production, and on an unknown project; 200 on Staging", async () => {
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "my-wing-46c77";
    expect((await call()).status).toBe(404);
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; process.env.VERCEL_ENV = "production";
    expect((await call()).status).toBe(404);
    delete process.env.VERCEL_ENV; delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    expect((await call()).status).toBe(404);
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2";
    expect((await call()).status).toBe(200);
    expect([...st.fs.data.keys()].filter((k) => k.includes("clubMembership")).length).toBe(1);
  });
});

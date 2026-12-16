import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";
import { parseBuyUrl, parseBook } from "@/lib/server/v1/content";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; saved: string[]; deleted: string[] } = { uid: "admin1", fs: makeFs(), saved: [], deleted: [] };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/server/media", () => ({ signPath: async (p: string) => ({ url: "https://signed.test/" + p, expiresAt: 1 }) }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  const storage = () => ({ bucket: () => ({ file: (p: string) => ({ save: async () => { st.saved.push(p); }, delete: async () => { st.deleted.push(p); } }) }) });
  return { admin: { firestore, storage }, getAdminApp: () => {} };
});

const json = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const img = (type: string, bytes: Uint8Array) => new Request("http://x/api", { method: "POST", headers: { "content-type": type }, body: bytes as any });
const jpg = () => { const b = new Uint8Array(500); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const png = () => { const b = new Uint8Array(500); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const as = (uid: string | null) => { st.uid = uid; };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as any;

const adminList = () => import("@/app/api/v1/admin/content/route");
const adminItem = () => import("@/app/api/v1/admin/content/[id]/route");
const adminStatus = () => import("@/app/api/v1/admin/content/[id]/status/route");
const adminCover = () => import("@/app/api/v1/admin/content/[id]/cover/route");
const memberList = () => import("@/app/api/v1/content/route");
const memberItem = () => import("@/app/api/v1/content/[id]/route");

const URL_OK = "https://bookpod.co.il/book/abc-1";
const book = (o: any = {}) => ({ title: "ספר", kind: "ספר", topic: "הרגלים", summary: "תקציר", body: "## אודות\n\nטקסט", book: { buyUrl: URL_OK, price: 59, discountCode: "" }, ...o });
async function create(body: any) { as("admin1"); const { POST } = await adminList(); const r = await POST(json("POST", body)); return { r, j: await r.json() }; }
async function publish(id: string, revision: number) { as("admin1"); const { POST } = await adminStatus(); const r = await POST(json("POST", { action: "publish", revision }), ctx(id)); return { r, j: await r.json() }; }

beforeEach(() => {
  st.fs = makeFs(); st.saved = []; st.deleted = [];
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role } : {});
  as("admin1");
});

describe("book buy link (pure)", () => {
  it("accepts https on the approved host and its subdomains only", () => {
    expect(parseBuyUrl(URL_OK)).toBe(URL_OK);
    expect(parseBuyUrl("https://www.bookpod.co.il/book/x")).toBe("https://www.bookpod.co.il/book/x");
    expect(parseBuyUrl("")).toBe("");
    for (const bad of ["http://bookpod.co.il/x", "javascript:alert(1)", "data:text/html,x", "https://evil.com/bookpod.co.il", "https://bookpod.co.il.evil.com/x", "https://user:pw@bookpod.co.il/x", "https://notbookpod.co.il/x", "https://bookpod.co.il/a b", "bookpod.co.il/x", 5, null]) expect(parseBuyUrl(bad as any)).toBeNull();
    expect(parseBuyUrl("https://bookpod.co.il/" + "a".repeat(1000))).toBeNull();
  });
  it("price 0..10000 with at most two decimals; discount code is a plain token", () => {
    expect(parseBook({ buyUrl: "", price: 49.9 })).toMatchObject({ ok: true, v: { price: 49.9 } });
    for (const p of [-1, 10001, "x", 1.234]) expect(parseBook({ buyUrl: "", price: p })).toMatchObject({ ok: false, reason: "book.price" });
    expect(parseBook({ discountCode: "CLUB10" })).toMatchObject({ ok: true, v: { discountCode: "CLUB10" } });
    for (const c of ["a b", "<b>", "x".repeat(41)]) expect(parseBook({ discountCode: c })).toMatchObject({ ok: false, reason: "book.discountCode" });
  });
});

describe("book items", () => {
  it("are forced to free access and reject non-https or foreign buy links; unknown book fields are dropped", async () => {
    const { r, j } = await create(book({ access: "רכישה נפרדת", price: 99, book: { buyUrl: URL_OK, price: 59, discountCode: "", extra: "x" } }));
    expect(r.status).toBe(201);
    expect(j).toMatchObject({ kind: "ספר", access: "חינם", price: 0, book: { buyUrl: URL_OK, price: 59, discountCode: "" } });
    expect(j.book.extra).toBeUndefined();
    for (const buyUrl of ["http://bookpod.co.il/x", "https://evil.com/x", "javascript:1"]) expect((await create(book({ book: { buyUrl, price: 5 } }))).r.status).toBe(400);
  });
  it("a book block on a non-book is refused, and changing a book into an article drops the block", async () => {
    expect((await create({ title: "מאמר", kind: "מאמר", book: { buyUrl: URL_OK, price: 5 } })).r.status).toBe(400);
    const { j } = await create(book());
    const { PUT } = await adminItem();
    const r = await PUT(json("PUT", { ...book({ kind: "מאמר", access: "חינם" }), book: undefined, revision: j.revision }), ctx(j.id));
    expect(r.status).toBe(200);
    expect((await r.json()).book).toBeUndefined();
  });
  it("publishing needs buy link, price, summary and about text; drafts only need a title", async () => {
    expect((await create({ title: "טיוטה", kind: "ספר" })).r.status).toBe(201);
    for (const o of [{ book: { buyUrl: "", price: 59 } }, { book: { buyUrl: URL_OK, price: 0 } }, { summary: "" }, { body: "" }]) {
      const { j } = await create(book(o));
      const p = await publish(j.id, j.revision);
      expect(p.r.status).toBe(422);
    }
    const { j } = await create(book());
    expect((await publish(j.id, j.revision)).r.status).toBe(200);
  });
  it("any signed-in user sees a published book, with its price and buy link, and no storage path", async () => {
    const { j } = await create(book({ book: { buyUrl: URL_OK, price: 59, discountCode: "CLUB10" } }));
    await publish(j.id, j.revision);
    as("alice");
    const list = await (await (await memberList()).GET(json("GET"))).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ kind: "ספר", book: { buyUrl: URL_OK, price: 59, discountCode: "CLUB10", coverUrl: "" } });
    const one = await (await (await memberItem()).GET(json("GET"), ctx(j.id))).json();
    expect(one.book.buyUrl).toBe(URL_OK);
    expect(one.cover).toBeUndefined();
  });
});

describe("book cover upload", () => {
  it("is admin only, books only, jpeg/png/webp with a real signature, max 4 MB", async () => {
    const { j } = await create(book());
    const { POST } = await adminCover();
    as("alice"); expect((await POST(img("image/jpeg", jpg()), ctx(j.id))).status).toBe(403);
    as(null); expect((await POST(img("image/jpeg", jpg()), ctx(j.id))).status).toBe(401);
    as("admin1");
    expect((await POST(img("image/jpeg", png()), ctx(j.id))).status).toBe(415);
    expect((await POST(img("image/svg+xml", jpg()), ctx(j.id))).status).toBe(415);
    expect((await POST(img("image/jpeg", new Uint8Array(4 * 1024 * 1024 + 1)), ctx(j.id))).status).toBe(413);
    expect((await POST(img("image/jpeg", jpg()), ctx("nope"))).status).toBe(404);
    const art = await create({ title: "מאמר", kind: "מאמר" });
    expect((await POST(img("image/jpeg", jpg()), ctx(art.j.id))).status).toBe(400);
    expect(st.saved).toHaveLength(0);
  });
  it("stores under covers/{id}, serves a signed URL to members, follows a replacement without republishing, and is removable", async () => {
    const { j } = await create(book());
    await publish(j.id, j.revision);
    const { POST, DELETE } = await adminCover();
    const up = await POST(img("image/jpeg", jpg()), ctx(j.id));
    expect(up.status).toBe(200);
    expect(st.saved).toEqual([`covers/${j.id}/cover.jpg`]);
    as("alice");
    let one = await (await (await memberItem()).GET(json("GET"), ctx(j.id))).json();
    expect(one.book.coverUrl).toBe(`https://signed.test/covers/${j.id}/cover.jpg`);
    as("admin1");
    await POST(img("image/png", png()), ctx(j.id));
    expect(st.deleted).toContain(`covers/${j.id}/cover.jpg`);
    as("alice");
    one = await (await (await memberItem()).GET(json("GET"), ctx(j.id))).json();
    expect(one.book.coverUrl).toBe(`https://signed.test/covers/${j.id}/cover.png`);
    as("admin1");
    expect((await DELETE(json("DELETE"), ctx(j.id))).status).toBe(200);
    as("alice");
    one = await (await (await memberItem()).GET(json("GET"), ctx(j.id))).json();
    expect(one.book.coverUrl).toBe("");
  });
  it("the editor sees the cover through the admin read, and a later edit keeps it", async () => {
    const { j } = await create(book());
    const { POST } = await adminCover();
    await POST(img("image/jpeg", jpg()), ctx(j.id));
    const { GET, PUT } = await adminItem();
    const g = await (await GET(json("GET"), ctx(j.id))).json();
    expect(g).toMatchObject({ hasCover: true, coverUrl: `https://signed.test/covers/${j.id}/cover.jpg` });
    const p = await (await PUT(json("PUT", { ...book({ title: "חדש" }), revision: g.revision }), ctx(j.id))).json();
    expect(p.hasCover).toBe(true);
  });
});

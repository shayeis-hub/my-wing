import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; verified: Record<string, boolean> } = { uid: "admin1", fs: makeFs(), verified: {} };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  const auth = () => ({ getUser: async (uid: string) => ({ email: `${uid}@Example.com`, emailVerified: st.verified[uid] !== false }) });
  return { admin: { firestore, auth }, getAdminApp: () => {} };
});

const req = (method: string, body?: unknown, url = "http://x/api") => new Request(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const ctx = (o: Record<string, string>) => ({ params: Promise.resolve(o) }) as any;

const aList = () => import("@/app/api/v1/admin/club-wings/route");
const aOne = () => import("@/app/api/v1/admin/club-wings/[id]/route");
const aStatus = () => import("@/app/api/v1/admin/club-wings/[id]/status/route");
const mList = () => import("@/app/api/v1/club-wings/route");
const mOne = () => import("@/app/api/v1/club-wings/[id]/route");
const mJoin = () => import("@/app/api/v1/club-wings/[id]/membership/route");
const mMine = () => import("@/app/api/v1/me/club-wing/route");
const rResolve = () => import("@/app/api/v1/internal/club-link/resolve/route");
const rConfirm = () => import("@/app/api/v1/internal/club-link/confirm/route");
const rDisc = () => import("@/app/api/v1/internal/club-link/disconnect/route");
const grants = () => import("@/app/api/v1/admin/grants/route");
const cleanup = () => import("@/lib/server/accountCleanup");

const wing = (o: any = {}) => ({ name: "כנף צפון", description: "קבוצה לצפון", region: "צפון", genderPolicy: "מעורב", ageMin: 30, ageMax: 50, capacity: 3, appWingId: "appw1", ...o });
async function create(body: any) { as("admin1"); const r = await (await aList()).POST(req("POST", body)); return { r, j: await r.json() }; }
async function setStatus(id: string, action: string, revision: number) { as("admin1"); const r = await (await aStatus()).POST(req("POST", { action, revision }), ctx({ id })); return { r, j: await r.json() }; }
async function open(body: any = wing()) { const c = await create(body); const p = await setStatus(c.j.id, "publish", c.j.revision); return { id: c.j.id as string, rev: p.j.revision as number }; }
const grantMember = async (uid: string) => { as("admin1"); return (await grants()).POST(req("POST", { uid, type: "membership", active: true })); };
async function join(uid: string, id: string, joined = true, sw = false) { as(uid); const r = await (await mJoin()).PUT(req("PUT", { joined, ...(sw ? { switch: true } : {}) }), ctx({ id })); return { r, j: await r.json() }; }
async function lib(uid: string, qs = "") { as(uid); const r = await (await mList()).GET(req("GET", undefined, `http://x/api/v1/club-wings${qs}`)); return { r, j: await r.json() }; }

beforeEach(async () => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV; process.env.CLUB_LINK_SECRET = "s".repeat(40);
  st.fs = makeFs(); st.verified = {};
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined], ["dan", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  for (const u of ["alice", "bob", "cara"]) await grantMember(u);
  as("admin1");
});


const SECRET = "s".repeat(40);
const sreq = (body: unknown, secret: string | null = SECRET) => new Request("http://x/api", { method: "POST", headers: { "Content-Type": "application/json", ...(secret === null ? {} : { "x-club-link-secret": secret }) }, body: JSON.stringify(body) });
const call = async (m: () => Promise<any>, body: unknown, secret: string | null = SECRET) => { const r = await (await m()).POST(sreq(body, secret)); return { r, j: await r.json() }; };

describe("internal club link (server to server)", () => {
  it("is invisible without a configured secret and rejects a wrong or missing one", async () => {
    delete process.env.CLUB_LINK_SECRET;
    expect((await call(rResolve, { email: "alice@example.com" })).r.status).toBe(404);
    process.env.CLUB_LINK_SECRET = "short";
    expect((await call(rResolve, { email: "alice@example.com" })).r.status).toBe(404);
    process.env.CLUB_LINK_SECRET = SECRET;
    expect((await call(rResolve, { email: "alice@example.com" }, "x".repeat(40))).r.status).toBe(401);
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice" }, null)).r.status).toBe(401);
    expect((await call(rDisc, { appUid: "app-alice" }, "")).r.status).toBe(401);
  });
  it("resolve: no seat, reserved seat, case-insensitive e-mail, bad input", async () => {
    const w = await open();
    expect((await call(rResolve, { email: "alice@example.com" })).j).toMatchObject({ link: null, reason: "none" });
    expect((await call(rResolve, { email: "nope" })).r.status).toBe(400);
    await join("alice", w.id);
    const r = await call(rResolve, { email: " Alice@EXAMPLE.com " });
    expect(r.r.status).toBe(200);
    expect(r.j.link).toMatchObject({ clubWingId: w.id, appWingId: "appw1", wingName: "כנף צפון", seatStatus: "שמור", clubUid: "alice" });
    expect(JSON.stringify(r.j)).not.toContain("bob");
  });
  it("resolve: expired reservation, closed wing and lost membership give no link", async () => {
    const w = await open(); await join("alice", w.id);
    expect((await call(rResolve, { email: "alice@example.com" })).j.link).not.toBeNull();
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2000-01-01T00:00:00.000Z";
    expect((await call(rResolve, { email: "alice@example.com" })).j).toMatchObject({ link: null, reason: "expired" });
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2999-01-01T00:00:00.000Z";
    await setStatus(w.id, "close", w.rev);
    expect((await call(rResolve, { email: "alice@example.com" })).j).toMatchObject({ link: null, reason: "closed" });
    await setStatus(w.id, "reopen", w.rev + 1);
    as("admin1"); await (await grants()).POST(req("POST", { uid: "alice", type: "membership", active: false }));
    expect((await call(rResolve, { email: "alice@example.com" })).j).toMatchObject({ link: null, reason: "not_entitled" });
  });
  it("confirm connects the seat, keeps the count, is idempotent and refuses another app account", async () => {
    const w = await open(); await join("alice", w.id); await join("bob", w.id);
    const c = await call(rConfirm, { email: "alice@example.com", appUid: "app-alice" });
    expect(c.r.status).toBe(200); expect(c.j).toMatchObject({ ok: true, again: false, clubWingId: w.id, appWingId: "appw1" });
    expect(st.fs.data.get("clubWingSeats/alice")).toMatchObject({ status: "מחובר", expiresAt: null, appUid: "app-alice" });
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice" })).j.again).toBe(true);
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-other" })).j.code).toBe("already_linked");
    as("admin1"); const adminView = (await (await aOne()).GET(req("GET"), ctx({ id: w.id })).then((r: any) => r.json()));
    expect(adminView).toMatchObject({ memberCount: 2, joinedCount: 1, reservedCount: 1 });
    as("alice"); const mine = await (await (await mMine()).GET(req("GET"))).json();
    expect(mine.wing.mine.status).toBe("מחובר"); expect(mine.appUrl).toBeNull();
    expect((await join("alice", w.id, false)).j.code).toBe("linked");
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "x" })).r.status).toBe(400);
  });
  it("confirm: unknown e-mail 404, expired reservation 409, no membership 403", async () => {
    const w = await open(); await join("alice", w.id); await join("bob", w.id);
    expect((await call(rConfirm, { email: "zed@example.com", appUid: "app-zed" })).r.status).toBe(404);
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2000-01-01T00:00:00.000Z";
    const e = await call(rConfirm, { email: "alice@example.com", appUid: "app-alice" });
    expect(e.r.status).toBe(409); expect(e.j.code).toBe("expired");
    as("admin1"); await (await grants()).POST(req("POST", { uid: "bob", type: "membership", active: false }));
    expect((await call(rConfirm, { email: "bob@example.com", appUid: "app-bob" })).r.status).toBe(403);
  });
  it("disconnect frees a connected seat and is idempotent", async () => {
    const w = await open(); await join("alice", w.id);
    await call(rConfirm, { email: "alice@example.com", appUid: "app-alice" });
    expect((await call(rDisc, { appUid: "app-alice" })).j.released).toBe(true);
    expect(st.fs.data.has("clubWingSeats/alice")).toBe(false);
    as("admin1"); expect((await (await (await aOne()).GET(req("GET"), ctx({ id: w.id }))).json()).memberCount).toBe(0);
    expect((await call(rDisc, { appUid: "app-alice" })).j.released).toBe(false);
    expect((await call(rDisc, { appUid: "!" })).r.status).toBe(400);
    expect((await join("alice", w.id)).r.status).toBe(200);
  });
});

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


const rIssue = () => import("@/app/api/v1/me/club-wing/link-token/route");
async function issue(uid: string | null) { as(uid); const r = await (await rIssue()).POST(req("POST")); return { r, j: await r.json() }; }
const tokenDocs = () => [...st.fs.data.entries()].filter(([k]) => k.startsWith("clubLinkTokens/"));

describe("club link: e-mail ownership proof", () => {
  it("issue: needs a signed-in member with a live seat; stores only a hash; url only when configured", async () => {
    const w = await open();
    expect((await issue(null)).r.status).toBe(401);
    expect((await issue("alice")).j.code).toBe("no_seat");
    await join("alice", w.id);
    const a = await issue("alice");
    expect(a.r.status).toBe(200);
    expect(a.j.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.j.url).toBeNull();
    expect(tokenDocs()).toHaveLength(1);
    expect(JSON.stringify([...st.fs.data.entries()])).not.toContain(a.j.token);
    expect(tokenDocs()[0][1]).toMatchObject({ uid: "alice", emailLower: "alice@example.com", wingId: w.id, usedAt: null, appUid: null });
    process.env.CLUB_WING_APP_URL = "https://wingpact.app/login";
    const b = await issue("alice");
    expect(b.j.url).toBe(`https://wingpact.app/login?club=${b.j.token}`);
    delete process.env.CLUB_WING_APP_URL;
    expect(Date.parse(b.j.expiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
  });
  it("issue: expired reservation, lost membership and archived wing get no token", async () => {
    const w = await open(); await join("alice", w.id);
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2000-01-01T00:00:00.000Z";
    expect((await issue("alice")).j.code).toBe("no_seat");
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2999-01-01T00:00:00.000Z";
    as("admin1"); await (await grants()).POST(req("POST", { uid: "alice", type: "membership", active: false }));
    expect((await issue("alice")).j.code).toBe("not_entitled");
    expect(tokenDocs()).toHaveLength(0);
  });
  it("resolve with proof: valid token links, wrong e-mail / unknown / malformed token do not", async () => {
    const w = await open(); await join("alice", w.id); await join("bob", w.id);
    const t = (await issue("alice")).j.token;
    expect((await call(rResolve, { email: "alice@example.com", proof: t })).j.link).toMatchObject({ clubWingId: w.id, clubUid: "alice" });
    expect((await call(rResolve, { email: "bob@example.com", proof: t })).j).toMatchObject({ link: null, reason: "bad_proof" });
    expect((await call(rResolve, { email: "alice@example.com", proof: "A".repeat(43) })).j).toMatchObject({ link: null, reason: "bad_proof" });
    expect((await call(rResolve, { email: "alice@example.com", proof: "short" })).r.status).toBe(400);
    expect((await call(rResolve, { email: "alice@example.com" })).j.link).not.toBeNull();
  });
  it("confirm with proof consumes the token once; the same app account may retry, another may not", async () => {
    const w = await open(); await join("alice", w.id);
    const t = (await issue("alice")).j.token;
    const c = await call(rConfirm, { email: "alice@example.com", appUid: "app-alice", proof: t });
    expect(c.r.status).toBe(200); expect(c.j).toMatchObject({ ok: true, again: false });
    expect(tokenDocs()[0][1]).toMatchObject({ appUid: "app-alice" }); expect(tokenDocs()[0][1].usedAt).toBeTruthy();
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice", proof: t })).j).toMatchObject({ ok: true, again: true });
    const other = await call(rConfirm, { email: "alice@example.com", appUid: "app-other", proof: t });
    expect(other.r.status).toBe(403); expect(other.j.code).toBe("bad_proof");
    expect((await call(rResolve, { email: "alice@example.com", proof: t })).j).toMatchObject({ link: null, reason: "bad_proof" });
    expect((await call(rResolve, { email: "alice@example.com", proof: t, appUid: "app-alice" })).j.link).toMatchObject({ seatStatus: "מחובר" });
    expect((await call(rResolve, { email: "alice@example.com", proof: t, appUid: "app-other" })).j.link).toBeNull();
  });
  it("confirm with proof: expired token, wrong e-mail and a token for a different wing are refused and not consumed", async () => {
    const w = await open(); await join("alice", w.id); await join("bob", w.id);
    const t = (await issue("alice")).j.token;
    expect((await call(rConfirm, { email: "bob@example.com", appUid: "app-bob", proof: t })).j.code).toBe("bad_proof");
    const [k, doc] = tokenDocs()[0];
    st.fs.data.set(k, { ...doc, expiresAt: "2000-01-01T00:00:00.000Z" });
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice", proof: t })).j.code).toBe("bad_proof");
    st.fs.data.set(k, { ...doc, wingId: "otherwing" });
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice", proof: t })).j.code).toBe("bad_proof");
    expect(st.fs.data.get("clubWingSeats/alice").status).toBe("שמור");
    expect(st.fs.data.get(k).usedAt).toBeNull();
  });
  it("confirm with proof: a failed seat transition does not burn the token", async () => {
    const w = await open(); await join("alice", w.id);
    const t = (await issue("alice")).j.token;
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2000-01-01T00:00:00.000Z";
    expect((await call(rConfirm, { email: "alice@example.com", appUid: "app-alice", proof: t })).j.code).toBe("expired");
    expect(tokenDocs()[0][1].usedAt).toBeNull();
  });
});

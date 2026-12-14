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
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs(); st.verified = {};
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined], ["dan", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  for (const u of ["alice", "bob", "cara"]) await grantMember(u);
  as("admin1");
});

describe("admin", () => {
  it("401 without token and 403 for a normal user on every admin route", async () => {
    for (const who of [null, "alice"]) {
      as(who); const want = who ? 403 : 401;
      expect((await (await aList()).GET(req("GET"))).status).toBe(want);
      expect((await (await aList()).POST(req("POST", wing()))).status).toBe(want);
      expect((await (await aOne()).GET(req("GET"), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aOne()).PUT(req("PUT", {}), ctx({ id: "x" }))).status).toBe(want);
      expect((await (await aStatus()).POST(req("POST", {}), ctx({ id: "x" }))).status).toBe(want);
    }
  });
  it("validates fields and defaults capacity to 25", async () => {
    for (const bad of [{ ...wing(), name: "" }, { ...wing(), region: "אונליין" }, { ...wing(), genderPolicy: "x" }, { ...wing(), ageMin: 17 }, { ...wing(), ageMin: 60, ageMax: 40 }, { ...wing(), capacity: 1 }, { ...wing(), appWingId: "a b" }]) {
      expect((await create(bad)).r.status).toBe(400);
    }
    const c = await create({ ...wing(), capacity: undefined });
    expect(c.r.status).toBe(201); expect(c.j.capacity).toBe(25); expect(c.j.status).toBe("טיוטה");
  });
  it("publish needs appWingId; lifecycle publish/close/reopen/archive", async () => {
    const noApp = await create(wing({ appWingId: null }));
    expect((await setStatus(noApp.j.id, "publish", noApp.j.revision)).r.status).toBe(422);
    const c = await create(wing());
    const p = await setStatus(c.j.id, "publish", c.j.revision);
    expect(p.j.status).toBe("פתוחה");
    expect((await setStatus(c.j.id, "publish", p.j.revision)).r.status).toBe(422);
    expect((await setStatus(c.j.id, "archive", p.j.revision)).r.status).toBe(422);
    const cl = await setStatus(c.j.id, "close", p.j.revision); expect(cl.j.status).toBe("סגורה");
    const ro = await setStatus(c.j.id, "reopen", cl.j.revision); expect(ro.j.status).toBe("פתוחה");
    expect((await setStatus(c.j.id, "close", 1)).r.status).toBe(409);
  });
  it("edit needs the current revision and cannot drop capacity below members", async () => {
    const { id, rev } = await open();
    await join("alice", id); await join("bob", id); await join("cara", id);
    as("admin1");
    const below = await (await aOne()).PUT(req("PUT", { ...wing({ capacity: 2 }), revision: rev }), ctx({ id }));
    expect(below.status).toBe(422);
    const ok = await (await aOne()).PUT(req("PUT", { ...wing({ capacity: 3 }), revision: rev }), ctx({ id }));
    expect(ok.status).toBe(200);
    const stale = await (await aOne()).PUT(req("PUT", { ...wing(), revision: 1 }), ctx({ id })); expect(stale.status).toBe(409);
  });
  it("admin views show counts and never the seat map", async () => {
    const { id } = await open(); await join("alice", id);
    as("admin1");
    const j = await (await (await aOne()).GET(req("GET"), ctx({ id }))).json();
    expect(j.memberCount).toBe(1); expect(j.reservedCount).toBe(1); expect(j.seats).toBeUndefined();
    const l = await (await (await aList()).GET(req("GET"))).json();
    expect(JSON.stringify(l)).not.toContain("alice");
  });
  it("archive only an empty closed wing", async () => {
    const { id, rev } = await open(); await join("alice", id);
    const cl = await setStatus(id, "close", rev);
    expect((await setStatus(id, "archive", cl.j.revision)).r.status).toBe(422);
  });
});

describe("library and filters", () => {
  it("lists open wings only and numbers, never members", async () => {
    await create(wing({ name: "טיוטה" }));
    const { id } = await open(wing({ name: "פתוחה" }));
    const j = (await lib("alice")).j;
    expect(j.items.map((x: any) => x.id)).toEqual([id]);
    expect(j.items[0]).toMatchObject({ capacity: 3, memberCount: 0, full: false, open: true, mine: null });
    expect(JSON.stringify(j)).not.toContain("seats");
  });
  it("filters by region, gender and age; national and mixed wings always match", async () => {
    await open(wing({ name: "צפון מעורב", region: "צפון", genderPolicy: "מעורב", ageMin: 30, ageMax: 50 }));
    await open(wing({ name: "דרום נשים", region: "דרום", genderPolicy: "נשים", ageMin: null, ageMax: null }));
    await open(wing({ name: "ארצי גברים", region: "ארצי", genderPolicy: "גברים", ageMin: 18, ageMax: 40 }));
    const names = async (qs: string) => (await lib("alice", qs)).j.items.map((x: any) => x.name);
    expect(await names("")).toHaveLength(3);
    expect(await names("?region=דרום")).toEqual(["דרום נשים", "ארצי גברים"]);
    expect(await names("?region=צפון&gender=נשים")).toEqual(["צפון מעורב"]);
    expect(await names("?gender=גברים&age=45")).toEqual(["צפון מעורב"]);
    expect(await names("?age=25")).toEqual(["דרום נשים", "ארצי גברים"]);
    expect((await lib("alice", "?region=x")).r.status).toBe(400);
    expect((await lib("alice", "?age=5")).r.status).toBe(400);
    expect((await lib(null as any)).r.status).toBe(401);
  });
});

describe("join, capacity and expiry", () => {
  it("needs an active club membership and a verified e-mail", async () => {
    const { id } = await open();
    expect((await join("dan", id)).j.code).toBe("not_entitled");
    st.verified.alice = false;
    expect((await join("alice", id)).j.code).toBe("email_not_verified");
    expect((await lib("alice")).j.items[0].memberCount).toBe(0);
  });
  it("reserves a seat, is idempotent, and stores the lower-cased verified e-mail only server side", async () => {
    const { id } = await open();
    const a = await join("alice", id);
    expect(a.r.status).toBe(200); expect(a.j.memberCount).toBe(1); expect(a.j.mine.status).toBe("שמור");
    expect((await join("alice", id)).j.memberCount).toBe(1);
    expect(st.fs.data.get("clubWingSeats/alice").emailLower).toBe("alice@example.com");
    expect(JSON.stringify(a.j)).not.toContain("example.com");
  });
  it("returns the app link when configured", async () => {
    process.env.CLUB_WING_APP_URL = "https://app.example/join";
    const { id } = await open();
    expect((await join("alice", id)).j.appUrl).toBe("https://app.example/join");
    delete process.env.CLUB_WING_APP_URL;
  });
  it("never exceeds the capacity", async () => {
    const { id } = await open(wing({ capacity: 2 }));
    await join("alice", id); await join("bob", id);
    const c = await join("cara", id);
    expect(c.r.status).toBe(409); expect(c.j.code).toBe("wing_full");
    expect((await lib("cara")).j.items[0]).toMatchObject({ memberCount: 2, full: true });
  });
  it("one wing at a time", async () => {
    const a = await open(wing({ name: "א" })), b = await open(wing({ name: "ב" }));
    await join("alice", a.id);
    const r = await join("alice", b.id);
    expect(r.r.status).toBe(409); expect(r.j.code).toBe("already_in_wing");
  });
  it("a closed or draft wing cannot be joined", async () => {
    const { id, rev } = await open(); await setStatus(id, "close", rev);
    expect((await join("alice", id)).j.code).toBe("wing_closed");
    const d = await create(wing()); expect((await join("alice", d.j.id)).r.status).toBe(404);
  });
  it("an expired reservation frees the seat and lets the member pick another wing", async () => {
    const a = await open(wing({ capacity: 2 })), b = await open(wing({ name: "ב" }));
    await join("alice", a.id); await join("bob", a.id);
    const w = st.fs.data.get(`clubWings/${a.id}`); w.seats.alice.expiresAt = "2000-01-01T00:00:00.000Z"; w.seats.bob.expiresAt = "2000-01-01T00:00:00.000Z";
    st.fs.data.get("clubWingSeats/alice").expiresAt = "2000-01-01T00:00:00.000Z";
    expect((await lib("cara")).j.items.find((x: any) => x.id === a.id).memberCount).toBe(0);
    expect((await join("cara", a.id)).r.status).toBe(200);
    expect((await join("alice", b.id)).r.status).toBe(200);
    expect(((await (await mMine()).GET(req("GET"))).status)).toBe(200);
  });
  it("switch moves a reserved seat atomically and frees the old wing", async () => {
    const a = await open(wing({ name: "א" })), b = await open(wing({ name: "ב" }));
    await join("alice", a.id);
    expect((await join("alice", b.id)).j.code).toBe("already_in_wing");
    const r = await join("alice", b.id, true, true);
    expect(r.r.status).toBe(200); expect(r.j.id).toBe(b.id); expect(r.j.mine.status).toBe("שמור");
    const items = (await lib("bob")).j.items;
    expect(items.find((x: any) => x.id === a.id).memberCount).toBe(0);
    expect(items.find((x: any) => x.id === b.id).memberCount).toBe(1);
    expect(st.fs.data.get("clubWingSeats/alice").wingId).toBe(b.id);
  });
  it("a switch to a full wing changes nothing; a connected seat cannot be switched", async () => {
    const a = await open(wing({ name: "א" })), b = await open(wing({ name: "ב", capacity: 2 }));
    await join("bob", b.id); await join("cara", b.id);
    await join("alice", a.id);
    const full = await join("alice", b.id, true, true);
    expect(full.r.status).toBe(409); expect(full.j.code).toBe("wing_full");
    expect(st.fs.data.get("clubWingSeats/alice").wingId).toBe(a.id);
    expect((await lib("bob")).j.items.find((x: any) => x.id === a.id).memberCount).toBe(1);
    st.fs.data.get("clubWingSeats/alice").status = "מחובר"; st.fs.data.get(`clubWings/${a.id}`).seats.alice = { status: "מחובר", expiresAt: null };
    const c2 = await open(wing({ name: "ג" }));
    const sw = await join("alice", c2.id, true, true);
    expect(sw.r.status).toBe(409); expect(sw.j.code).toBe("linked_switch_unavailable");
  });
  it("leave cancels a reserved seat, is idempotent, and refuses a connected seat", async () => {
    const { id } = await open();
    await join("alice", id);
    expect((await join("alice", id, false)).j.memberCount).toBe(0);
    expect((await join("alice", id, false)).r.status).toBe(200);
    await join("bob", id);
    st.fs.data.get("clubWingSeats/bob").status = "מחובר"; st.fs.data.get(`clubWings/${id}`).seats.bob = { status: "מחובר", expiresAt: null };
    const r = await join("bob", id, false);
    expect(r.r.status).toBe(409); expect(r.j.code).toBe("linked");
  });
  it("my seat endpoint shows only my own seat", async () => {
    const { id } = await open();
    as("alice"); expect((await (await (await mMine()).GET(req("GET"))).json()).wing).toBeNull();
    await join("alice", id);
    as("alice"); const j = await (await (await mMine()).GET(req("GET"))).json();
    expect(j.wing).toMatchObject({ id, memberCount: 1, mine: { status: "שמור" } });
    as("bob"); expect((await (await (await mMine()).GET(req("GET"))).json()).wing).toBeNull();
  });
  it("one wing endpoint hides drafts and closed wings from non-members", async () => {
    const d = await create(wing());
    as("alice"); expect((await (await mOne()).GET(req("GET"), ctx({ id: d.j.id }))).status).toBe(404);
    const { id, rev } = await open(); await join("alice", id); await setStatus(id, "close", rev);
    as("alice"); expect((await (await mOne()).GET(req("GET"), ctx({ id }))).status).toBe(200);
    as("bob"); expect((await (await mOne()).GET(req("GET"), ctx({ id }))).status).toBe(404);
  });
});

describe("account deletion", () => {
  it("releasing a seat frees the count", async () => {
    const { id } = await open(); await join("alice", id);
    const { releaseSeat } = await import("@/lib/server/v1/clubWings");
    await releaseSeat("alice");
    expect(st.fs.data.has("clubWingSeats/alice")).toBe(false);
    expect((await lib("bob")).j.items[0].memberCount).toBe(0);
    await releaseSeat("alice");
    void cleanup;
  });
});

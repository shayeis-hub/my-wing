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

const SECRET = "s".repeat(40);
let fetchFn: any;
const stubFetch = (ok: boolean) => { fetchFn = vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => ({ removed: true, released: true }) })); vi.stubGlobal("fetch", fetchFn); };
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
const leaveR = () => import("@/app/api/wing/leave/route");
const rmR = () => import("@/app/api/internal/club/remove-member/route");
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
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV; process.env.CLUB_LINK_SECRET = SECRET; process.env.CLUB_LINK_ENABLED = "1"; process.env.CLUB_API_URL = "https://club.example"; process.env.WINGPACT_API_URL = "https://app.example"; process.env.CLUB_OWNER_UID = "owner1"; stubFetch(true);
  st.fs = makeFs(); st.verified = {};
  for (const [u, role] of [["admin1", "admin"], ["alice", undefined], ["bob", undefined], ["cara", undefined], ["dan", undefined]] as const) st.fs.data.set(`users/${u}`, role ? { role, displayName: u } : { displayName: u });
  for (const u of ["alice", "bob", "cara"]) await grantMember(u);
  as("admin1");
});


const post = (body: unknown, headers: Record<string, string> = {}) => new Request("http://x/api", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const H = { "x-club-link-secret": SECRET };
const setApp = () => {
  st.fs.data.set("users/app1", { displayName: "A", wingId: "aw1", wingIds: ["aw1", "other"] });
  st.fs.data.set("users/owner1", { displayName: "owner" });
  st.fs.data.set("wings/aw1", { name: "w", ownerId: "owner1", isClubWing: true, memberIds: ["owner1", "app1"], members: [{ uid: "owner1" }, { uid: "app1" }] });
  st.fs.data.set("wings/plain1", { name: "p", ownerId: "owner1", memberIds: ["owner1", "app1"], members: [{ uid: "owner1" }, { uid: "app1" }] });
};

describe("leaving a club wing in the app", () => {
  it("frees the club seat first; a failed release stops the leave", async () => {
    setApp(); as("app1"); stubFetch(false);
    const bad = await (await leaveR()).POST(post({ wingId: "aw1" }, {}) as any);
    expect(bad.status).toBe(500); expect(st.fs.data.get("wings/aw1").memberIds).toContain("app1");
    stubFetch(true);
    const ok = await (await leaveR()).POST(post({ wingId: "aw1" }) as any);
    expect(ok.status).toBe(200); expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
    expect(fetchFn.mock.calls[0][0]).toBe("https://club.example/api/v1/internal/club-link/disconnect");
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ appUid: "app1" });
  });
  it("a normal wing, or the flag off, never calls the club", async () => {
    setApp(); as("app1");
    await (await leaveR()).POST(post({ wingId: "plain1" }) as any); expect(fetchFn).not.toHaveBeenCalled();
    delete process.env.CLUB_LINK_ENABLED;
    await (await leaveR()).POST(post({ wingId: "aw1" }) as any); expect(fetchFn).not.toHaveBeenCalled();
  });
  it("account deletion also frees a connected seat", () => {
    const src = require("fs").readFileSync("lib/server/accountCleanup.ts", "utf8");
    expect(src).toContain("clubDisconnect(uid)");
  });
});

describe("POST /api/internal/club/remove-member", () => {
  it("needs the secret, only touches club wings, never the owner, and is idempotent", async () => {
    setApp();
    expect((await (await rmR()).POST(post({ appUid: "app1", appWingId: "aw1" }, { "x-club-link-secret": "z".repeat(40) }))).status).toBe(401);
    expect((await (await rmR()).POST(post({ appUid: "app1", appWingId: "plain1" }, H))).status).toBe(403);
    expect((await (await rmR()).POST(post({ appUid: "owner1", appWingId: "aw1" }, H))).status).toBe(403);
    expect((await (await rmR()).POST(post({ appUid: "!", appWingId: "aw1" }, H))).status).toBe(400);
    const r = await (await (await rmR()).POST(post({ appUid: "app1", appWingId: "aw1" }, H))).json();
    expect(r.removed).toBe(true);
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
    expect(st.fs.data.get("users/app1").wingIds).toEqual(["other"]); expect(st.fs.data.get("users/app1").wingId).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
    expect((await (await (await rmR()).POST(post({ appUid: "app1", appWingId: "aw1" }, H))).json()).removed).toBe(false);
  });
});

describe("switching away from a connected seat", () => {
  const old = "2000-01-01T00:00:00.000Z";
  async function connected(linkedAt: string | null = old) {
    const a = await open(wing({ name: "א", appWingId: "aw1" })), b = await open(wing({ name: "ב", appWingId: "aw2", capacity: 2 }));
    await join("alice", a.id);
    st.fs.data.get("clubWingSeats/alice").status = "מחובר"; st.fs.data.get("clubWingSeats/alice").appUid = "app1"; st.fs.data.get("clubWingSeats/alice").linkedAt = linkedAt; st.fs.data.get("clubWingSeats/alice").expiresAt = null;
    st.fs.data.get(`clubWings/${a.id}`).seats.alice = { status: "מחובר", expiresAt: null };
    return { a, b };
  }
  it("removes the member from the old app wing, then moves the seat (reserved, no app uid)", async () => {
    const { a, b } = await connected(); stubFetch(true);
    const r = await join("alice", b.id, true, true);
    expect(r.r.status).toBe(200); expect(r.j.mine.status).toBe("שמור");
    expect(fetchFn.mock.calls[0][0]).toBe("https://app.example/api/internal/club/remove-member");
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ appUid: "app1", appWingId: "aw1" });
    expect(st.fs.data.get("clubWingSeats/alice")).toMatchObject({ wingId: b.id, status: "שמור" }); expect(st.fs.data.get("clubWingSeats/alice").appUid).toBeUndefined();
    expect(Object.keys(st.fs.data.get(`clubWings/${a.id}`).seats)).toEqual([]);
  });
  it("30 day cooldown: too soon changes nothing and calls nothing", async () => {
    const { b } = await connected(new Date().toISOString()); stubFetch(true);
    const r = await join("alice", b.id, true, true);
    expect(r.r.status).toBe(409); expect(r.j.code).toBe("switch_too_soon"); expect(fetchFn).not.toHaveBeenCalled();
    expect(st.fs.data.get("clubWingSeats/alice").status).toBe("מחובר");
  });
  it("a full target, a failed app removal and a missing Wingpact config all leave the seat connected", async () => {
    const { a, b } = await connected();
    for (const u of ["bob", "cara"]) await join(u, b.id);
    stubFetch(true);
    expect((await join("alice", b.id, true, true)).j.code).toBe("wing_full"); expect(fetchFn).not.toHaveBeenCalled();
    const c = await open(wing({ name: "ג", appWingId: "aw3" }));
    stubFetch(false);
    const f = await join("alice", c.id, true, true); expect(f.r.status).toBe(502); expect(f.j.code).toBe("app_removal_failed");
    expect(st.fs.data.get("clubWingSeats/alice")).toMatchObject({ wingId: a.id, status: "מחובר" });
    delete process.env.WINGPACT_API_URL; stubFetch(true);
    expect((await join("alice", c.id, true, true)).j.code).toBe("linked_switch_unavailable"); expect(fetchFn).not.toHaveBeenCalled();
  });
});

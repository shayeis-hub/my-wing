import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; token: any; fetchFn: any } = { uid: "admin1", fs: makeFs(), token: null, fetchFn: null };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  const auth = () => ({ verifyIdToken: async () => { if (!st.token) throw new Error("bad"); return st.token; } });
  return { admin: { firestore, auth }, getAdminApp: () => {} };
});

const SECRET = "s".repeat(40);
const link = () => import("@/app/api/club/link/route");
const create = () => import("@/app/api/internal/club/create-wing/route");
const aList = () => import("@/app/api/v1/admin/club-wings/route");
const aStatus = () => import("@/app/api/v1/admin/club-wings/[id]/status/route");
const ctx = (o: Record<string, string>) => ({ params: Promise.resolve(o) }) as any;
const post = (body: unknown, headers: Record<string, string> = {}, url = "http://x/api") => new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const callLink = async (body: unknown = {}, bearer: string | null = "tok") => { const r = await (await link()).POST(post(body, bearer ? { Authorization: `Bearer ${bearer}` } : {}) as any); return { r, j: await r.json() }; };
const club = (resolve: any, confirm: any = { ok: true, status: 200, json: { ok: true } }) => { st.fetchFn = vi.fn(async (url: string) => { const x: any = String(url).includes("/resolve") ? resolve : confirm; if (x instanceof Error) throw x; return { ok: x.ok, status: x.status, json: async () => x.json }; }); vi.stubGlobal("fetch", st.fetchFn); };
const LINK = { link: { clubWingId: "cw1", appWingId: "aw1", wingName: "כנף צפון", seatStatus: "שמור", clubUid: "c1" } };

beforeEach(() => {
  st.fs = makeFs(); st.uid = "admin1"; st.token = { uid: "app1", email: "Alice@Example.com", email_verified: true, name: "Alice" };
  process.env.CLUB_LINK_ENABLED = "1"; process.env.CLUB_LINK_SECRET = SECRET; process.env.CLUB_API_URL = "https://club.example"; process.env.CLUB_OWNER_UID = "owner1"; delete process.env.WINGPACT_API_URL;
  st.fs.data.set("users/app1", { displayName: "Alice", wingId: "old1", wingIds: ["old1"] });
  st.fs.data.set("users/owner1", { displayName: "צוות דרך קבע" });
  st.fs.data.set("users/admin1", { role: "admin" });
  st.fs.data.set("wings/aw1", { name: "כנף צפון", ownerId: "owner1", memberIds: ["owner1"], members: [{ uid: "owner1", displayName: "צוות דרך קבע" }] });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected fetch"); }));
});

describe("POST /api/club/link", () => {
  it("flag off: answers enabled:false and calls nothing", async () => {
    delete process.env.CLUB_LINK_ENABLED;
    const r = await callLink(); expect(r.j).toEqual({ enabled: false });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
  });
  it("needs a valid token; an unverified e-mail never links and never calls the club", async () => {
    expect((await callLink({}, null)).r.status).toBe(401);
    st.token = null; expect((await callLink()).r.status).toBe(401);
    st.token = { uid: "app1", email: "alice@example.com", email_verified: false };
    expect((await callLink()).j).toEqual({ enabled: true, linked: false });
  });
  it("links: confirm first, then joins; e-mail comes from the token, not the body; previous wing stays", async () => {
    club({ ok: true, status: 200, json: LINK });
    const r = await callLink({ email: "mallory@example.com", appUid: "other" });
    expect(r.j).toMatchObject({ enabled: true, linked: true, again: false, wingId: "aw1", wingName: "כנף צפון" });
    const calls = st.fetchFn.mock.calls.map((c: any) => [c[0], JSON.parse(c[1].body), c[1].headers["x-club-link-secret"]]);
    expect(calls[0][0]).toBe("https://club.example/api/v1/internal/club-link/resolve"); expect(calls[0][1]).toEqual({ email: "alice@example.com" });
    expect(calls[1][0]).toBe("https://club.example/api/v1/internal/club-link/confirm"); expect(calls[1][1]).toEqual({ email: "alice@example.com", appUid: "app1" });
    expect(calls[1][2]).toBe(SECRET);
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1", "app1"]);
    expect(st.fs.data.get("wings/aw1").members[1]).toMatchObject({ uid: "app1", displayName: "Alice" });
    expect(st.fs.data.get("users/app1")).toMatchObject({ wingId: "aw1", wingIds: ["old1", "aw1"] });
  });
  it("unverified e-mail + proof: sends the proof to the club, e-mail from the token, then joins", async () => {
    st.token = { uid: "app1", email: "Alice@Example.com", email_verified: false, name: "Alice" };
    const P = "p".repeat(43);
    club({ ok: true, status: 200, json: LINK });
    const r = await callLink({ proof: P, email: "mallory@example.com" });
    expect(r.j).toMatchObject({ enabled: true, linked: true, wingId: "aw1" });
    const calls = st.fetchFn.mock.calls.map((c: any) => [c[0], JSON.parse(c[1].body)]);
    expect(calls[0][1]).toEqual({ email: "alice@example.com", proof: P, appUid: "app1" });
    expect(calls[1][1]).toEqual({ email: "alice@example.com", appUid: "app1", proof: P });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1", "app1"]);
  });
  it("unverified e-mail: a malformed proof or none never calls the club; a refused proof does not link", async () => {
    st.token = { uid: "app1", email: "alice@example.com", email_verified: false };
    expect((await callLink({ proof: "short" })).j).toEqual({ enabled: true, linked: false });
    expect((await callLink()).j).toEqual({ enabled: true, linked: false });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
    club({ ok: true, status: 200, json: { link: null, reason: "bad_proof" } });
    expect((await callLink({ proof: "p".repeat(43) })).j).toEqual({ enabled: true, linked: false, reason: "bad_proof" });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
    club({ ok: true, status: 200, json: LINK }, { ok: false, status: 403, json: { code: "bad_proof" } });
    expect((await callLink({ proof: "p".repeat(43) })).j).toMatchObject({ linked: false, reason: "bad_proof" });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
  });
  it("verified e-mail never sends the proof, so it is not spent", async () => {
    club({ ok: true, status: 200, json: LINK });
    await callLink({ proof: "p".repeat(43) });
    const calls = st.fetchFn.mock.calls.map((c: any) => JSON.parse(c[1].body));
    expect(calls[0]).toEqual({ email: "alice@example.com" }); expect(calls[1]).toEqual({ email: "alice@example.com", appUid: "app1" });
  });
  it("is idempotent", async () => {
    club({ ok: true, status: 200, json: LINK });
    await callLink(); const r = await callLink();
    expect(r.j).toMatchObject({ linked: true, again: true });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1", "app1"]);
    expect(st.fs.data.get("users/app1").wingIds).toEqual(["old1", "aw1"]);
  });
  it("no seat in the club: nothing changes", async () => {
    club({ ok: true, status: 200, json: { link: null, reason: "none" } });
    expect((await callLink()).j).toEqual({ enabled: true, linked: false });
    expect(st.fetchFn).toHaveBeenCalledTimes(1);
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]);
  });
  it("a seat already connected to another app account is refused before joining", async () => {
    club({ ok: true, status: 200, json: LINK }, { ok: false, status: 409, json: { code: "already_linked" } });
    expect((await callLink()).j).toMatchObject({ linked: false, reason: "already_linked" });
    expect(st.fs.data.get("wings/aw1").memberIds).toEqual(["owner1"]); expect(st.fs.data.get("users/app1").wingId).toBe("old1");
  });
  it("club unreachable or user document not created yet: asks to retry, changes nothing", async () => {
    club(new Error("down"));
    expect((await callLink()).j).toMatchObject({ linked: false, retry: true });
    club({ ok: true, status: 200, json: LINK }); st.fs.data.delete("users/app1");
    expect((await callLink()).j).toMatchObject({ linked: false, retry: true });
    expect(st.fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/internal/club/create-wing", () => {
  const H = { "x-club-link-secret": SECRET };
  it("hidden without a secret, 401 on a wrong one", async () => {
    expect((await (await create()).POST(post({ clubWingId: "cw1", name: "x" }, H))).status).toBe(200);
    delete process.env.CLUB_LINK_SECRET;
    expect((await (await create()).POST(post({ clubWingId: "cw1", name: "x" }, H))).status).toBe(404);
    process.env.CLUB_LINK_SECRET = SECRET;
    expect((await (await create()).POST(post({ clubWingId: "cw1", name: "x" }, { "x-club-link-secret": "z".repeat(40) }))).status).toBe(401);
  });
  it("creates the app wing owned by the club account, idempotent, owner wingId untouched", async () => {
    const a = await (await (await create()).POST(post({ clubWingId: "cw9", name: "כנף דרום" }, H))).json();
    expect(a.created).toBe(true);
    const w = st.fs.data.get(`wings/${a.appWingId}`);
    expect(w).toMatchObject({ name: "כנף דרום", ownerId: "owner1", memberIds: ["owner1"], clubWingId: "cw9", isClubWing: true });
    expect(typeof w.inviteToken).toBe("string");
    const b = await (await (await create()).POST(post({ clubWingId: "cw9", name: "כנף דרום" }, H))).json();
    expect(b).toEqual({ appWingId: a.appWingId, created: false });
    expect(st.fs.data.get("users/owner1").wingId).toBeUndefined();
  });
  it("validates input and the owner configuration", async () => {
    expect((await (await create()).POST(post({ clubWingId: "bad id", name: "x" }, H))).status).toBe(400);
    expect((await (await create()).POST(post({ clubWingId: "cw1", name: "" }, H))).status).toBe(400);
    delete process.env.CLUB_OWNER_UID; expect((await (await create()).POST(post({ clubWingId: "cw1", name: "x" }, H))).status).toBe(503);
    process.env.CLUB_OWNER_UID = "nobody"; expect((await (await create()).POST(post({ clubWingId: "cw1", name: "x" }, H))).status).toBe(503);
  });
});

describe("publishing a club wing opens the app wing", () => {
  const draft = { name: "כנף חדשה", description: "d", region: "צפון", genderPolicy: "מעורב", ageMin: null, ageMax: null, capacity: 5, appWingId: null };
  const mk = async () => { st.uid = "admin1"; const c = await (await (await aList()).POST(post(draft))).json(); return c; };
  it("fills appWingId from the Wingpact answer", async () => {
    process.env.WINGPACT_API_URL = "https://app.example";
    st.fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ appWingId: "aw77", created: true }) })); vi.stubGlobal("fetch", st.fetchFn);
    const c = await mk();
    const r = await (await aStatus()).POST(post({ action: "publish", revision: c.revision }) as any, ctx({ id: c.id }));
    expect(r.status).toBe(200); expect((await r.json()).appWingId).toBe("aw77");
    expect(st.fs.data.get(`clubWings/${c.id}`)).toMatchObject({ status: "פתוחה", appWingId: "aw77" });
    expect(JSON.parse(st.fetchFn.mock.calls[0][1].body)).toEqual({ clubWingId: c.id, name: "כנף חדשה" });
  });
  it("a failed call keeps the wing a draft (502)", async () => {
    process.env.WINGPACT_API_URL = "https://app.example";
    st.fetchFn = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })); vi.stubGlobal("fetch", st.fetchFn);
    const c = await mk();
    const r = await (await aStatus()).POST(post({ action: "publish", revision: c.revision }) as any, ctx({ id: c.id }));
    expect(r.status).toBe(502);
    expect(st.fs.data.get(`clubWings/${c.id}`).status).toBe("טיוטה");
  });
  it("without the Wingpact side configured, the old rule stays: an app wing id is required", async () => {
    const c = await mk();
    const r = await (await aStatus()).POST(post({ action: "publish", revision: c.revision }) as any, ctx({ id: c.id }));
    expect(r.status).toBe(422);
  });
});

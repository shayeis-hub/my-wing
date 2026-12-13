import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; rate: boolean } = { uid: "alice", fs: makeFs(), rate: true };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => st.rate }));
vi.mock("@/lib/server/media", () => ({ signPath: async (p: string) => ({ url: `https://s.test/${p}`, expiresAt: 1 }) }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});
const req = (method: string, url: string, body?: unknown) => new Request("http://x" + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const as = (u: string | null) => { st.uid = u; };
const idRoute = () => import("@/app/api/v1/me/weights/[id]/route");
const listRoute = () => import("@/app/api/v1/me/weights/route");
const prefsRoute = () => import("@/app/api/v1/me/preferences/route");
const feedRoute = () => import("@/app/api/v1/wings/[id]/feed/route");
const put = async (id: string, body: unknown) => { const r = await (await idRoute()).PUT(req("PUT", "/w", body), { params: Promise.resolve({ id }) }); return { s: r.status, j: await r.json() }; };
const list = async () => (await (await (await listRoute()).GET(req("GET", "/w"))).json()).items as any[];
const ID = "legacy_w_w1_alice_2027-02-10";

beforeEach(() => { st.fs = makeFs(); st.rate = true; as("alice"); });

describe("PUT /me/weights/{id}", () => {
  it("creates the record, then a retry is a no-op and a correction updates the SAME record (no duplicate)", async () => {
    const a = await put(ID, { localDate: "2027-02-10", weightKg: 80 });
    expect(a.s).toBe(201);
    const b = await put(ID, { localDate: "2027-02-10", weightKg: 80 });
    expect(b.s).toBe(200); expect(b.j.createdAt).toBe(a.j.createdAt);
    const c = await put(ID, { localDate: "2027-02-10", weightKg: 79.2 });
    expect(c.s).toBe(200);
    const items = await list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: ID, localDate: "2027-02-10", weightKg: 79.2, createdAt: a.j.createdAt, source: "wing-dual-write" });
  });
  it("lives only in the caller's own personal collection", async () => {
    await put(ID, { localDate: "2027-02-10", weightKg: 80 });
    expect([...st.fs.data.keys()].filter((k) => /weight/i.test(k))).toEqual([`users/alice/trackWeights/${ID}`]);
  });
  it("the id is bound to the caller and the date: another user's id, a wrong date or a malformed id is rejected and nothing is written", async () => {
    expect((await put("legacy_w_w1_bob_2027-02-10", { localDate: "2027-02-10", weightKg: 80 })).s).toBe(400);
    expect((await put(ID, { localDate: "2027-02-11", weightKg: 80 })).s).toBe(400);
    for (const bad of ["x", "legacy_w_", "idem_abc", "legacy_w_w1_alice_2027-02-10/../x", "legacy_w_w1_alice_notadate"]) expect((await put(bad, { localDate: "2027-02-10", weightKg: 80 })).s).toBe(400);
    expect([...st.fs.data.keys()].filter((k) => /track/.test(k))).toEqual([]);
  });
  it("validates the body like POST: range, unknown keys, no wing or uid fields", async () => {
    for (const body of [{ localDate: "2027-02-10", weightKg: 10 }, { localDate: "2027-02-10", weightKg: 80, uid: "bob" }, { localDate: "2027-02-10", weightKg: 80, wingId: "w1" }, { weightKg: 80 }, {}]) expect((await put(ID, body)).s).toBe(400);
  });
  it("401 anonymous, 429 when rate limited", async () => {
    as(null); expect((await put(ID, { localDate: "2027-02-10", weightKg: 80 })).s).toBe(401);
    as("alice"); st.rate = false; expect((await put(ID, { localDate: "2027-02-10", weightKg: 80 })).s).toBe(429);
  });
  it("two users with the same wing and date keep separate records; neither can read or change the other's", async () => {
    await put(ID, { localDate: "2027-02-10", weightKg: 80 });
    as("bob");
    const b = await put("legacy_w_w1_bob_2027-02-10", { localDate: "2027-02-10", weightKg: 95 });
    expect(b.s).toBe(201);
    expect((await list()).map((x) => x.weightKg)).toEqual([95]);
    expect((await put(ID, { localDate: "2027-02-10", weightKg: 1000 })).s).toBe(400);
    as("alice");
    expect((await list()).map((x) => x.weightKg)).toEqual([80]);
    expect(st.fs.data.get(`users/alice/trackWeights/${ID}`).weightKg).toBe(80);
  });
  it("a later backfill-style document with the same id and a migratedFrom marker keeps its marker on update", async () => {
    st.fs.data.set(`users/alice/trackWeights/${ID}`, { localDate: "2027-02-10", weightKg: 80, occurredAt: "2027-02-10T00:00:00.000Z", createdAt: "2027-02-10T00:00:00.000Z", migratedFrom: { wingId: "w1", id: "alice_2027-02-10", kind: "weight" } });
    await put(ID, { localDate: "2027-02-10", weightKg: 79 });
    expect(st.fs.data.get(`users/alice/trackWeights/${ID}`)).toMatchObject({ weightKg: 79, migratedFrom: { wingId: "w1" }, createdAt: "2027-02-10T00:00:00.000Z" });
  });
});

describe("privacy: sharing consent and weight are independent", () => {
  const seedWing = () => st.fs.data.set("wings/w1", { memberIds: ["alice", "bob"], members: [{ uid: "alice", displayName: "ALICE" }, { uid: "bob", displayName: "BOB" }] });
  const feedAsBob = async () => { as("bob"); const r = await (await feedRoute()).GET(req("GET", "/api/v1/wings/w1/feed"), { params: Promise.resolve({ id: "w1" }) }); return { s: r.status, text: JSON.stringify(await r.json()) }; };
  const setSharing = async (sharing: Record<string, boolean>) => { as("alice"); const cur = st.fs.data.get("users/alice/clubPrefs/main"); const r = await (await prefsRoute()).PUT(req("PUT", "/p", { revision: cur?.revision ?? 0, sharing })); expect(r.status).toBe(200); };
  it("with every sharing flag on, the saved weight never reaches the wing feed", async () => {
    seedWing();
    await setSharing({ shareName: true, shareMeals: true, shareProgress: true, shareWeight: true });
    as("alice"); await put(ID, { localDate: "2027-02-10", weightKg: 73.7 });
    const f = await feedAsBob();
    expect(f.s).toBe(200);
    for (const leak of ["73.7", "weight", "trackWeights", "kg"]) expect(f.text.toLowerCase()).not.toContain(leak.toLowerCase());
  });
  it("revoking every sharing consent stops exposure but does NOT delete the owner's personal weight", async () => {
    seedWing();
    await setSharing({ shareName: true, shareMeals: true, shareProgress: true });
    as("alice"); await put(ID, { localDate: "2027-02-10", weightKg: 73.7 });
    await setSharing({ shareName: false, shareMeals: false, shareProgress: false });
    expect((await feedAsBob()).text).not.toContain("73.7");
    as("alice");
    expect((await list()).map((x) => x.weightKg)).toEqual([73.7]);
    expect(st.fs.data.has(`users/alice/trackWeights/${ID}`)).toBe(true);
  });
  it("the owner keeps the history after leaving the wing", async () => {
    seedWing(); as("alice"); await put(ID, { localDate: "2027-02-10", weightKg: 73.7 });
    st.fs.data.set("wings/w1", { memberIds: ["bob"], members: [{ uid: "bob", displayName: "BOB" }] });
    expect((await list()).map((x) => x.weightKg)).toEqual([73.7]);
  });
});

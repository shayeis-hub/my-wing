import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "alice", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", () => ({ admin: { firestore: (...a: any[]) => st.fs.firestore(...a) }, getAdminApp: () => {} }));
vi.mock("@/lib/server/media", () => ({ signPath: async (path: string, ttl = 900) => ({ url: `https://signed.test/${path}?ttl=${ttl}`, expiresAt: Date.now() + ttl * 1000 }) }));
(vi.mocked as any);
// route modules read admin.firestore.FieldPath / FieldValue statically
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

const H = (extra: Record<string, string> = {}) => ({ "Content-Type": "application/json", ...extra });
const req = (method: string, url: string, body?: unknown, h: Record<string, string> = {}) => new Request("http://x" + url, { method, headers: H(h), body: body === undefined ? undefined : JSON.stringify(body) });
const as = (uid: string | null) => { st.uid = uid; };
const meal = (o: any = {}) => ({ mealType: "lunch", mealDate: "2027-02-10", description: "salad", calories: 320, ...o });
const seedWing = (id = "w1", members = ["alice", "bob"]) => st.fs.data.set(`wings/${id}`, { memberIds: members, members: members.map((u) => ({ uid: u, displayName: u.toUpperCase() })) });
const share = (uid: string, sharing: any) => st.fs.data.set(`users/${uid}/clubPrefs/main`, { sharing, revision: 1 });

const meals = () => import("@/app/api/v1/me/meals/route");
const mealId = () => import("@/app/api/v1/me/meals/[id]/route");
const checkins = () => import("@/app/api/v1/me/checkins/route");
const weights = () => import("@/app/api/v1/me/weights/route");
const activity = () => import("@/app/api/v1/me/activity/route");
const feed = () => import("@/app/api/v1/wings/[id]/feed/route");
const feedOf = async (wing: string) => { const { GET } = await feed(); const r = await GET(req("GET", `/api/v1/wings/${wing}/feed`), { params: Promise.resolve({ id: wing }) }); return { status: r.status, body: await r.json() }; };

beforeEach(() => { st.fs = makeFs(); as("alice"); });

describe("personal tracking works without a wing or any entitlement", () => {
  it("DATA-01 creates, reads back the same record; replay with the same Idempotency-Key does not duplicate", async () => {
    const { POST, GET } = await meals();
    const a = await POST(req("POST", "/m", meal(), { "Idempotency-Key": "key-12345678" }));
    expect(a.status).toBe(201);
    const first = await a.json();
    const b = await POST(req("POST", "/m", meal(), { "Idempotency-Key": "key-12345678" }));
    expect(b.status).toBe(200);
    expect((await b.json()).id).toBe(first.id);
    const list = await (await GET(req("GET", "/m"))).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ description: "salad", calories: 320, revision: 1 });
  });
  it("401 without a token", async () => {
    as(null);
    const { POST } = await meals();
    expect((await POST(req("POST", "/m", meal()))).status).toBe(401);
  });
});

describe("DATA-02 concurrent updates", () => {
  it("the second writer with a stale revision gets 409 and nothing is lost", async () => {
    const { POST } = await meals(); const { PATCH } = await mealId();
    const id = (await (await POST(req("POST", "/m", meal()))).json()).id;
    const ctx = { params: Promise.resolve({ id }) };
    expect((await PATCH(req("PATCH", "/m", { revision: 1, calories: 400 }), ctx)).status).toBe(200);
    const stale = await PATCH(req("PATCH", "/m", { revision: 1, calories: 999 }), ctx);
    expect(stale.status).toBe(409);
    expect(st.fs.data.get(`users/alice/trackMeals/${id}`).calories).toBe(400);
  });
  it("check-in is unique per day: second create without revision conflicts, update with it works", async () => {
    const { POST } = await checkins();
    expect((await POST(req("POST", "/c", { localDate: "2027-02-10", mood: 4 }))).status).toBe(201);
    expect((await POST(req("POST", "/c", { localDate: "2027-02-10", mood: 2 }))).status).toBe(409);
    expect((await POST(req("POST", "/c", { localDate: "2027-02-10", mood: 2, revision: 1 }))).status).toBe(200);
  });
});

describe("DATA-03 leaving or switching wings never loses personal data", () => {
  it("history stays with the user; the feed stops showing a member who left", async () => {
    seedWing("w1", ["alice", "bob"]);
    share("alice", { shareMeals: true, shareName: true });
    const { POST, GET } = await meals();
    await POST(req("POST", "/m", meal()));
    as("bob");
    expect((await feedOf("w1")).body.meals).toHaveLength(1);
    // alice leaves w1 and joins w2
    st.fs.data.set("wings/w1", { memberIds: ["bob"], members: [{ uid: "bob", displayName: "BOB" }] });
    seedWing("w2", ["alice", "carol"]);
    expect((await feedOf("w1")).body.meals).toHaveLength(0);
    as("alice");
    expect((await (await GET(req("GET", "/m"))).json()).items).toHaveLength(1);
    expect((await feedOf("w1")).status).toBe(403);
    expect((await feedOf("w2")).body.meals).toHaveLength(1);
  });
});

describe("DATA-04 steps from overlapping sources are not double counted", () => {
  it("highest-priority source wins, re-import of one source overwrites", async () => {
    const { POST, GET } = await activity();
    await POST(req("POST", "/a", { localDate: "2027-02-10", source: "manual", steps: 9000 }));
    await POST(req("POST", "/a", { localDate: "2027-02-10", source: "healthkit", steps: 8000 }));
    await POST(req("POST", "/a", { localDate: "2027-02-10", source: "healthkit", steps: 8200 }));
    const b = await (await GET(req("GET", "/a"))).json();
    expect(b.items).toHaveLength(1);
    expect(b.items[0].effective).toEqual({ steps: 8200, source: "healthkit" });
    expect(b.items[0].bySource).toEqual({ manual: 9000, healthkit: 8200 });
  });
});

describe("PRIV-01 weight and mood are never visible to other members", () => {
  it("even with every sharing flag on, the group view has no weight, mood, notes, macros, media or uid", async () => {
    seedWing();
    share("alice", { shareName: true, shareMeals: true, shareWeight: true, shareProgress: true });
    as("alice");
    await (await weights()).POST(req("POST", "/w", { localDate: "2027-02-10", weightKg: 73.7 }));
    await (await checkins()).POST(req("POST", "/c", { localDate: new Date().toISOString().slice(0, 10), mood: 2, notes: "secret-note", waterGlasses: 3 }));
    await (await meals()).POST(req("POST", "/m", meal({ notes: "private-meal-note", protein: 41, mediaPath: "meals/alice/p.jpg" })));
    await (await activity()).POST(req("POST", "/a", { localDate: new Date().toISOString().slice(0, 10), source: "manual", steps: 5000 }));
    as("bob");
    const { status, body } = await feedOf("w1");
    expect(status).toBe(200);
    const text = JSON.stringify(body);
    for (const leak of ["73.7", "weight", "secret-note", "private-meal-note", "mood", "protein", "meals/alice", "photoUrl", "\"alice\"", "notes"]) expect(text).not.toContain(leak);
    expect(body.meals[0]).toMatchObject({ description: "salad", calories: 320, author: "ALICE", mine: false });
    expect(body.progress.find((p: any) => !p.mine)).toMatchObject({ checkinDaysLast7: 1, stepsToday: 5000 });
  });
  it("nothing is shared by default", async () => {
    seedWing();
    as("alice"); await (await meals()).POST(req("POST", "/m", meal()));
    as("bob");
    const { body } = await feedOf("w1");
    expect(body.meals).toHaveLength(0);
    expect(body.progress.filter((p: any) => !p.mine)).toHaveLength(0);
  });
  it("a check-in cannot carry weight (indirect exposure is closed at the source)", async () => {
    const { POST } = await checkins();
    expect((await POST(req("POST", "/c", { localDate: "2027-02-10", weightKg: 80 }))).status).toBe(400);
  });
  it("a name is shown only with shareName; otherwise anonymous", async () => {
    seedWing(); share("alice", { shareMeals: true });
    as("alice"); await (await meals()).POST(req("POST", "/m", meal()));
    as("bob");
    expect((await feedOf("w1")).body.meals[0].author).toBeNull();
  });
});

describe("revocation and PRIV-02", () => {
  it("withdrawing consent removes the data from the group view immediately", async () => {
    seedWing(); share("alice", { shareMeals: true, shareProgress: true });
    as("alice"); await (await meals()).POST(req("POST", "/m", meal()));
    as("bob");
    expect((await feedOf("w1")).body.meals).toHaveLength(1);
    share("alice", { shareMeals: false, shareProgress: false });
    const after = (await feedOf("w1")).body;
    expect(after.meals).toHaveLength(0);
    expect(after.progress.filter((p: any) => !p.mine)).toHaveLength(0);
  });
  it("a non-member (or a missing wing) gets the same 403", async () => {
    seedWing("w1", ["alice", "bob"]);
    as("mallory");
    expect((await feedOf("w1")).status).toBe(403);
    expect((await feedOf("nope")).status).toBe(403);
  });
});

describe("isolation and validation", () => {
  it("users only ever see their own data; another user's document id cannot be addressed", async () => {
    as("alice");
    const id = (await (await (await meals()).POST(req("POST", "/m", meal()))).json()).id;
    as("bob");
    expect((await (await (await meals()).GET(req("GET", "/m"))).json()).items).toHaveLength(0);
    const { PATCH, DELETE } = await mealId();
    expect((await PATCH(req("PATCH", "/m", { revision: 1, calories: 1 }), { params: Promise.resolve({ id }) })).status).toBe(404);
    await DELETE(req("DELETE", "/m"), { params: Promise.resolve({ id }) });
    expect(st.fs.data.has(`users/alice/trackMeals/${id}`)).toBe(true);
  });
  it("rejects unknown fields, other users' media, URLs and bad numbers", async () => {
    const { POST } = await meals();
    for (const bad of [meal({ userId: "bob" }), meal({ mediaPath: "meals/bob/x.jpg" }), meal({ mediaPath: "http://169.254.169.254/x" }), meal({ calories: -1 }), meal({ mealType: "brunch" }), meal({ mealDate: "2027-13-40" }), meal({ description: "" })]) {
      expect((await POST(req("POST", "/m", bad))).status).toBe(400);
    }
    expect((await POST(req("POST", "/m", meal({ mediaPath: "meals/alice/photo.jpg" })))).status).toBe(201);
  });
  it("paginates with an opaque cursor and rejects a forged one", async () => {
    const { POST, GET } = await meals();
    for (let i = 0; i < 5; i++) await POST(req("POST", "/m", meal({ occurredAt: `2026-12-0${i + 1}T10:00:00.000Z`, description: "m" + i })));
    const p1 = await (await GET(req("GET", "/m?limit=2"))).json();
    expect(p1.items.map((x: any) => x.description)).toEqual(["m4", "m3"]);
    const p2 = await (await GET(req("GET", "/m?limit=2&cursor=" + p1.nextCursor))).json();
    expect(p2.items.map((x: any) => x.description)).toEqual(["m2", "m1"]);
    expect((await GET(req("GET", "/m?cursor=garbage"))).status).toBe(400);
  });
});

describe("PHOTO sharing: consent, short-lived URLs, revocation", () => {
  const withPhoto = async () => { seedWing(); as("alice"); await (await meals()).POST(req("POST", "/m", meal({ mediaPath: "meals/alice/p.jpg" }))); as("bob"); };
  it("no photo unless the owner enabled BOTH shareMeals and sharePhotos", async () => {
    await withPhoto();
    for (const s of [{}, { shareMeals: true }, { sharePhotos: true }]) {
      share("alice", s); const { body } = await feedOf("w1");
      expect(JSON.stringify(body)).not.toContain("signed.test"); expect(JSON.stringify(body)).not.toContain("meals/alice");
    }
  });
  it("with consent the URL is signed for at most 5 minutes, and the owner's path never appears raw", async () => {
    await withPhoto(); share("alice", { shareMeals: true, sharePhotos: true });
    const { body } = await feedOf("w1");
    const m = body.meals[0];
    expect(m.photoUrl).toContain("ttl=300");
    expect(m.photoExpiresAt - Date.now()).toBeLessThanOrEqual(300_000 + 1000);
    expect(Object.keys(m)).not.toContain("mediaPath");
  });
  it("revocation stops new URLs immediately; an issued URL lives at most the 5 minute TTL", async () => {
    await withPhoto(); share("alice", { shareMeals: true, sharePhotos: true });
    const issued = (await feedOf("w1")).body.meals[0];
    share("alice", { shareMeals: true, sharePhotos: false });
    const after = (await feedOf("w1")).body.meals[0];
    expect(after.photoUrl).toBeUndefined();
    expect(after.description).toBe("salad");
    expect(issued.photoExpiresAt - Date.now()).toBeLessThanOrEqual(300_000 + 1000);
  });
  it("a photo path that points into another user's folder is never signed", async () => {
    seedWing(); as("alice");
    st.fs.data.set("users/alice/trackMeals/evil", { mealType: "lunch", mealDate: "2027-02-10", description: "x", calories: 1, occurredAt: new Date().toISOString(), mediaPath: "meals/bob/secret.jpg", revision: 1 });
    share("alice", { shareMeals: true, sharePhotos: true }); as("bob");
    expect(JSON.stringify((await feedOf("w1")).body)).not.toContain("signed.test");
  });
  it("the owner always sees their own photo", async () => {
    await withPhoto(); as("alice");
    expect((await feedOf("w1")).body.meals[0].photoUrl).toContain("meals/alice/p.jpg");
  });
});

describe("OWNERSHIP is independent of entitlements (commercial status never blocks or hides own data)", () => {
  it("a user with an expired trial and no grants can read, write, export-list and delete own history", async () => {
    st.fs.data.set("users/alice", { subscriptionStatus: "expired", trialEndsAt: "2020-01-01T00:00:00Z" });
    as("alice");
    const c = await (await meals()).POST(req("POST", "/m", meal()));
    expect(c.status).toBe(201); const { id } = await c.json();
    expect((await (await meals()).GET(req("GET", "/m"))).status).toBe(200);
    expect((await (await mealId()).DELETE(req("DELETE", "/m"), { params: Promise.resolve({ id }) })).status).toBeLessThan(300);
  });
});

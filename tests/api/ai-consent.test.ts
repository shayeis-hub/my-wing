import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; fetchFn: any } = { uid: "club1", fs: makeFs(), fetchFn: null };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

const SECRET = "s".repeat(40);
const consent = () => import("@/app/api/v1/me/ai-consent/route");
const internal = () => import("@/app/api/internal/club/ai-consent/route");
const ctxRoute = () => import("@/app/api/internal/club/coach-context/route");
const req = (method: string, body?: unknown, headers: Record<string, string> = {}) => new Request("http://x/api", { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const callInternal = async (body: unknown, secret: string | null = SECRET) => (await internal()).POST(req("POST", body, secret ? { "x-club-link-secret": secret } : {}));
const get = async () => { const r = await (await consent()).GET(req("GET")); return { r, j: await r.json() }; };
const put = async (body: unknown) => { const r = await (await consent()).PUT(req("PUT", body)); return { r, j: await r.json() }; };
const prefs = () => st.fs.data.get("users/appuid1/clubPrefs/main");
const logs = () => [...st.fs.data.entries()].filter(([k]) => k.startsWith("users/appuid1/consents/")).map(([, v]) => `${v.key}=${v.value}:${v.source}`);

// The club route calls the app backend over HTTP; here that call is routed straight into the app route handler.
const wireApp = () => { st.fetchFn = vi.fn(async (_url: string, init: any) => { const r = await callInternal(JSON.parse(init.body), init.headers["x-club-link-secret"]); return new Response(await r.text(), { status: r.status }); }); vi.stubGlobal("fetch", st.fetchFn); };

beforeEach(() => {
  st.fs = makeFs(); st.uid = "club1";
  process.env.CLUB_LINK_SECRET = SECRET; process.env.WINGPACT_API_URL = "https://app.example"; delete process.env.VERCEL_ENV;
  st.fs.data.set("users/club1", { displayName: "חברה" });
  st.fs.data.set("users/appuid1", { displayName: "חברה", wingId: "cw1" });
  st.fs.data.set("clubWingSeats/club1", { wingId: "cw1", status: "מחובר", appUid: "appuid1" });
  wireApp();
});

describe("app side: /api/internal/club/ai-consent", () => {
  it("is hidden without the secret, refuses a wrong secret, a bad appUid, a bad value or an unknown user", async () => {
    delete process.env.CLUB_LINK_SECRET;
    expect((await callInternal({ appUid: "appuid1" })).status).toBe(404);
    process.env.CLUB_LINK_SECRET = SECRET;
    expect((await callInternal({ appUid: "appuid1" }, "x".repeat(40))).status).toBe(401);
    expect((await callInternal({ appUid: "../x" })).status).toBe(400);
    expect((await callInternal({ appUid: "appuid1", value: "yes" })).status).toBe(400);
    expect((await callInternal({ appUid: "nobody1" })).status).toBe(404);
  });

  it("reads without writing, sets and clears the consent, keeps other preferences, bumps the revision and logs real changes only", async () => {
    st.fs.data.set("users/appuid1/clubPrefs/main", { sharing: { shareName: true }, notifications: { community: false }, revision: 4 });
    expect(await (await callInternal({ appUid: "appuid1" })).json()).toEqual({ aiProcessing: false });
    expect(prefs().revision).toBe(4);
    expect(await (await callInternal({ appUid: "appuid1", value: true })).json()).toEqual({ aiProcessing: true });
    await callInternal({ appUid: "appuid1", value: true });
    expect(prefs()).toMatchObject({ sharing: { shareName: true }, notifications: { community: false }, ai: { aiProcessing: true }, revision: 5 });
    await callInternal({ appUid: "appuid1", value: false });
    expect(prefs().ai.aiProcessing).toBe(false);
    expect(logs()).toEqual(["ai.aiProcessing=true:club", "ai.aiProcessing=false:club"]);
  });
});

describe("club side: /api/v1/me/ai-consent", () => {
  it("says unavailable for a member who has not connected an app account, and refuses to change it", async () => {
    st.fs.data.set("clubWingSeats/club1", { wingId: "cw1", status: "שמור" });
    expect((await get()).j).toMatchObject({ available: false, aiProcessing: false });
    expect((await put({ aiProcessing: true })).r.status).toBe(409);
    expect(st.fetchFn).not.toHaveBeenCalled();
  });

  it("reads and changes the consent of the connected app account, and the app side then shares the summary only when it is on", async () => {
    st.fs.data.set("wings/cw1", { isClubWing: true, memberIds: ["appuid1"] });
    expect((await get()).j).toMatchObject({ available: true, aiProcessing: false });
    const ctx = async () => (await (await ctxRoute()).POST(req("POST", { appUid: "appuid1" }, { "x-club-link-secret": SECRET }))).json();
    expect(await ctx()).toMatchObject({ consent: false });
    expect((await put({ aiProcessing: true })).j).toMatchObject({ available: true, aiProcessing: true });
    expect(await ctx()).toMatchObject({ consent: true });
    expect((await put({ aiProcessing: false })).j.aiProcessing).toBe(false);
    expect(await ctx()).toMatchObject({ consent: false });
    expect(logs()).toEqual(["ai.aiProcessing=true:club", "ai.aiProcessing=false:club"]);
  });

  it("takes the app account from the seat only: extra fields and non-boolean values are rejected", async () => {
    expect((await put({ aiProcessing: true, appUid: "victim01" })).r.status).toBe(400);
    expect((await put({ aiProcessing: "true" })).r.status).toBe(400);
    expect((await put({})).r.status).toBe(400);
    expect(st.fetchFn).not.toHaveBeenCalled();
  });

  it("answers 503 when the app backend cannot be reached, and 401 without a token", async () => {
    st.fetchFn = vi.fn(async () => { throw new Error("down"); }); vi.stubGlobal("fetch", st.fetchFn);
    expect((await get()).r.status).toBe(503);
    expect((await put({ aiProcessing: true })).r.status).toBe(503);
    st.uid = null;
    expect((await get()).r.status).toBe(401);
  });
});

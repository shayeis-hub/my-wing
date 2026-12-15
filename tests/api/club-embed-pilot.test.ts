import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs>; minted: string[] } = { uid: "clubU", fs: makeFs(), minted: [] };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  const auth = () => ({ createCustomToken: async (uid: string) => { st.minted.push(uid); return `tok_${uid}`; } });
  return { admin: { firestore, auth }, getAdminApp: () => {} };
});
const SECRET = "s".repeat(40);
const tokenR = () => import("@/app/api/internal/club/embed-token/route");
const embedR = () => import("@/app/api/v1/me/club-wing/embed/route");
const rq = (body: unknown, secret: string | null = SECRET) => new Request("http://x/api", { method: "POST", headers: { "Content-Type": "application/json", ...(secret ? { "x-club-link-secret": secret } : {}) }, body: JSON.stringify(body) });
let fetchFn: any;

beforeEach(() => {
  process.env.CLUB_LINK_SECRET = SECRET; delete process.env.CLUB_LINK_ENABLED; process.env.CLUB_EMBED_ENABLED = "1"; process.env.WINGPACT_API_URL = "https://app.example"; delete process.env.VERCEL_ENV;
  st.fs = makeFs(); st.minted = []; st.uid = "clubU";
  st.fs.data.set("users/appuser1", { wingId: "aw1" });
  st.fs.data.set("wings/aw1", { isClubWing: true, memberIds: ["appuser1"] });
  st.fs.data.set("users/plain01", { wingId: "aw2" });
  st.fs.data.set("wings/aw2", { memberIds: ["plain01"] });
  st.fs.data.set("clubWingSeats/clubU", { appUid: "appuser1", wingId: "w1", status: "מחובר" });
  fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ token: "tok_appuser1" }) })); vi.stubGlobal("fetch", fetchFn);
});

describe("embed-token (Wingpact, server-to-server)", () => {
  it("EMB-01 needs the shared secret", async () => {
    expect((await (await tokenR()).POST(rq({ appUid: "appuser1" }, null))).status).toBe(401);
    expect(st.minted).toEqual([]);
  });
  it("EMB-02 mints a token for a club-wing member", async () => {
    const r = await (await tokenR()).POST(rq({ appUid: "appuser1" }));
    expect(r.status).toBe(200); expect((await r.json()).token).toBe("tok_appuser1"); expect(st.minted).toEqual(["appuser1"]);
  });
  it("EMB-03 refuses an ordinary (non-club) user and unknown users", async () => {
    expect((await (await tokenR()).POST(rq({ appUid: "plain01" }))).status).toBe(403);
    expect((await (await tokenR()).POST(rq({ appUid: "ghost001" }))).status).toBe(404);
    expect(st.minted).toEqual([]);
  });
  it("EMB-04 disabled flag answers 404", async () => {
    delete process.env.CLUB_EMBED_ENABLED;
    expect((await (await tokenR()).POST(rq({ appUid: "appuser1" }))).status).toBe(404);
  });
});

describe("POST /api/v1/me/club-wing/embed (club API)", () => {
  const go = async () => { const r = await (await embedR()).POST(new Request("http://x/api", { method: "POST" })); return { r, j: await r.json() }; };
  it("EMB-05 connected member gets a fragment url", async () => {
    const { r, j } = await go();
    expect(r.status).toBe(200); expect(j.url).toBe("https://app.example/embed/start#t=tok_appuser1");
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ appUid: "appuser1" });
  });
  it("EMB-06 member without a connected seat gets 409", async () => {
    st.fs.data.set("clubWingSeats/clubU", { appUid: "appuser1", wingId: "w1", status: "שמור" });
    expect((await go()).r.status).toBe(409); expect(fetchFn).not.toHaveBeenCalled();
  });
  it("EMB-07 flag off is 404; signed-out is 401", async () => {
    delete process.env.CLUB_EMBED_ENABLED; expect((await go()).r.status).toBe(404);
    process.env.CLUB_EMBED_ENABLED = "1"; st.uid = null; expect((await go()).r.status).toBe(401);
  });
});

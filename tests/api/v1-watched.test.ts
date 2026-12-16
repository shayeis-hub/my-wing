import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string | null; fs: ReturnType<typeof makeFs> } = { uid: "alice", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore }, getAdminApp: () => {} };
});

const req = (method: string) => new Request("http://x/api", { method });
const ctx = (contentId: string) => ({ params: Promise.resolve({ contentId }) }) as any;
const list = () => import("@/app/api/v1/me/watched/route");
const one = () => import("@/app/api/v1/me/watched/[contentId]/route");

beforeEach(() => {
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "wingpact-staging-9d2"; delete process.env.VERCEL_ENV;
  st.fs = makeFs(); st.uid = "alice";
  st.fs.data.set("users/alice", {}); st.fs.data.set("users/bob", {});
  st.fs.data.set("contentPublished/rec1", { kind: "הקלטה", access: "חינם", title: "הקלטה" });
  st.fs.data.set("contentPublished/art1", { kind: "מאמר", access: "חינם", title: "מאמר" });
  st.fs.data.set("contentPublished/rec2", { kind: "הקלטה", access: "חברים", title: "הקלטה לחברים" });
});

describe("watched recordings", () => {
  it("401 without a token", async () => {
    st.uid = null;
    expect((await (await list()).GET(req("GET"))).status).toBe(401);
    expect((await (await one()).PUT(req("PUT"), ctx("rec1"))).status).toBe(401);
  });
  it("marks a readable recording and lists it with a count", async () => {
    const r = await (await one()).PUT(req("PUT"), ctx("rec1"));
    expect(r.status).toBe(200);
    const j = await (await (await list()).GET(req("GET"))).json();
    expect(j.count).toBe(1);
    expect(j.items[0].contentId).toBe("rec1");
  });
  it("is idempotent and keeps the first watch time", async () => {
    const a = await (await (await one()).PUT(req("PUT"), ctx("rec1"))).json();
    const b = await (await (await one()).PUT(req("PUT"), ctx("rec1"))).json();
    expect(b.watchedAt).toBe(a.watchedAt);
    expect((await (await (await list()).GET(req("GET"))).json()).count).toBe(1);
  });
  it("404 for a non-recording, an unknown id, a bad id, or content the caller cannot read", async () => {
    for (const id of ["art1", "nope", "bad id!", "rec2"]) expect((await (await one()).PUT(req("PUT"), ctx(id))).status).toBe(404);
    expect((await (await (await list()).GET(req("GET"))).json()).count).toBe(0);
  });
  it("never shows another member's watched items", async () => {
    await (await one()).PUT(req("PUT"), ctx("rec1"));
    st.uid = "bob";
    expect((await (await (await list()).GET(req("GET"))).json()).count).toBe(0);
  });
});

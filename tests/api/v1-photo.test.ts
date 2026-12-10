import { describe, it, expect, vi, beforeEach } from "vitest";
import { checkPhoto } from "@/lib/server/v1/photo";

const st: { uid: string | null; saved: any[]; deleted: string[]; sets: any[]; rate: boolean } = { uid: "alice", saved: [], deleted: [], sets: [], rate: true };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => st.rate }));
vi.mock("@/lib/server/media", () => ({ signPath: async (p: string) => ({ url: "https://signed/" + p, expiresAt: 1 }) }));
vi.mock("@/lib/firebase/admin", () => {
  const firestore: any = () => ({ doc: (p: string) => ({ set: async (d: any) => { st.sets.push({ p, d }); } }) });
  firestore.FieldValue = { delete: () => "DEL" };
  const storage = () => ({ bucket: () => ({ file: (p: string) => ({ save: async (_b: any, o: any) => { st.saved.push({ p, o }); }, delete: async () => { st.deleted.push(p); } }) }) });
  return { admin: { firestore, storage }, getAdminApp: () => {} };
});

const jpg = () => { const b = new Uint8Array(500); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const png = () => { const b = new Uint8Array(500); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const post = (type: string | null, body: Uint8Array, extra: Record<string, string> = {}) =>
  new Request("http://x", { method: "POST", headers: { ...(type ? { "content-type": type } : {}), ...extra }, body: body as any });
beforeEach(() => { Object.assign(st, { uid: "alice", saved: [], deleted: [], sets: [], rate: true }); });

describe("photo contract (pure)", () => {
  it("accepts matching type+signature only", () => {
    expect(checkPhoto("image/jpeg", jpg())).toMatchObject({ ok: true, ext: "jpg" });
    expect(checkPhoto("image/png; charset=x", png())).toMatchObject({ ok: true, ext: "png" });
    expect(checkPhoto("image/jpeg", png())).toMatchObject({ ok: false, status: 415 });
    for (const t of ["image/svg+xml", "text/html", "application/octet-stream", "image/gif", null, ""]) expect(checkPhoto(t, jpg())).toMatchObject({ ok: false, status: 415 });
    expect(checkPhoto("image/jpeg", new Uint8Array(2 * 1024 * 1024))).toMatchObject({ ok: false, status: 413 });
    expect(checkPhoto("image/jpeg", new Uint8Array(10))).toMatchObject({ ok: false, status: 400 });
  });
});

describe("POST /api/v1/me/photo", () => {
  it("401 anonymous", async () => {
    st.uid = null;
    const { POST } = await import("@/app/api/v1/me/photo/route");
    expect((await POST(post("image/jpeg", jpg()))).status).toBe(401);
    expect(st.saved).toHaveLength(0);
  });
  it("stores under the caller's own path only, removes other extensions, returns a short-lived signed URL", async () => {
    const { POST } = await import("@/app/api/v1/me/photo/route");
    const r = await POST(post("image/jpeg", jpg(), { "x-uid": "mallory" }));
    expect(r.status).toBe(200);
    expect(st.saved.map((s) => s.p)).toEqual(["avatars/alice/club.jpg"]);
    expect(st.deleted.sort()).toEqual(["avatars/alice/club.png", "avatars/alice/club.webp"]);
    expect(st.sets[0].p).toBe("users/alice");
    expect((await r.json()).url).toContain("avatars/alice/club.jpg");
  });
  it("rejects disguised files, oversize bodies and URL-shaped bodies without writing", async () => {
    const { POST } = await import("@/app/api/v1/me/photo/route");
    expect((await POST(post("image/png", jpg()))).status).toBe(415);
    expect((await POST(post("image/jpeg", new Uint8Array(2 * 1024 * 1024)))).status).toBe(413);
    expect((await POST(post("image/jpeg", new TextEncoder().encode("http://169.254.169.254/latest/meta-data/".padEnd(200, "x"))))).status).toBe(415);
    expect(st.saved).toHaveLength(0);
  });
  it("429 when uploads are rate limited", async () => {
    st.rate = false;
    const { POST } = await import("@/app/api/v1/me/photo/route");
    expect((await POST(post("image/jpeg", jpg()))).status).toBe(429);
  });
});

describe("DELETE /api/v1/me/photo", () => {
  it("removes only the caller's files", async () => {
    const { DELETE } = await import("@/app/api/v1/me/photo/route");
    expect((await DELETE(new Request("http://x", { method: "DELETE" }))).status).toBe(200);
    expect(st.deleted.every((p) => p.startsWith("avatars/alice/"))).toBe(true);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

const state: { uid: string | null; wingMember: boolean; reserve: boolean; userDoc: any; sets: any[]; updates: any[]; refunds?: number; aiFail?: boolean } =
  { uid: "alice", wingMember: true, reserve: true, userDoc: {}, sets: [], updates: [] };

vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => state.uid }));
vi.mock("@/lib/server/notifyAuth", () => ({ isWingMember: async () => ({ ok: state.wingMember, memberIds: [] }) }));
vi.mock("@/lib/server/limits", () => ({
  getLimits: async () => ({ closeDay: 3, free: {}, premium: {} }),
  reserveUsage: async () => state.reserve,
  makeRefund: () => async () => { state.refunds = (state.refunds ?? 0) + 1; return true; },
}));
vi.mock("@/lib/ai/claude", () => ({ generatePersonalDaySummary: async () => { if (state.aiFail) throw new Error("provider down"); return { summary: "ok" }; } }));
vi.mock("@/lib/book/habits", () => ({ getCurrentHabit: () => undefined }));
vi.mock("@/lib/firebase/admin", () => {
  const docRef = (path: string) => ({
    get: async () => ({ exists: true, data: () => state.userDoc }),
    set: async (d: any, o: any) => { state.sets.push({ path, d, o }); },
    update: async (d: any) => { state.updates.push({ path, d }); },
  });
  const firestore = () => ({
    doc: docRef,
    collection: (c: string) => ({
      doc: (id: string) => docRef(`${c}/${id}`),
      where: () => ({ get: async () => ({ docs: [] }) }),
      get: async () => ({ docs: [] }),
    }),
  });
  return { admin: { firestore }, getAdminApp: () => {} };
});

const req = (body: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(body) }) as any;
beforeEach(() => { Object.assign(state, { uid: "alice", wingMember: true, reserve: true, userDoc: {}, sets: [], updates: [] }); });

describe("S-01 coach/activate", () => {
  it("rejects unauthenticated", async () => {
    state.uid = null;
    const { POST } = await import("@/app/api/coach/activate/route");
    expect((await POST(req({ plan: "free" }))).status).toBe(401);
  });
  for (const plan of ["basic", "extended", "unlimited"]) {
    it(`403 for paid plan ${plan}, nothing written`, async () => {
      const { POST } = await import("@/app/api/coach/activate/route");
      const res = await POST(req({ plan }));
      expect(res.status).toBe(403);
      expect(state.sets).toHaveLength(0);
    });
  }
  it("free trial first time: 200 with expiry", async () => {
    state.userDoc = {};
    const { POST } = await import("@/app/api/coach/activate/route");
    const res = await POST(req({ plan: "free" }));
    expect(res.status).toBe(200);
    expect(state.sets[0].d.coach.plan).toBe("free");
    expect(state.sets[0].d.coach.expiresAt).toBeTruthy();
  });
  it("free trial second time: 409", async () => {
    state.userDoc = { coach: { plan: "free", expiresAt: "2026-01-01" } };
    const { POST } = await import("@/app/api/coach/activate/route");
    expect((await POST(req({ plan: "free" }))).status).toBe(409);
  });
});

describe("S-05 close-day", () => {
  const body = { wingId: "w1", userId: "victim", date: "2026-12-09", checkin: { id: "victim_2026-12-09", userName: "x" } };
  it("401 without token", async () => {
    state.uid = null;
    const { POST } = await import("@/app/api/ai/close-day/route");
    expect((await POST(req(body))).status).toBe(401);
  });
  it("403 when caller is not a wing member", async () => {
    state.wingMember = false;
    const { POST } = await import("@/app/api/ai/close-day/route");
    expect((await POST(req(body))).status).toBe(403);
    expect(state.updates).toHaveLength(0);
  });
  it("AI/provider failure refunds the reservation once; limit/validation errors do not", async () => {
    const { POST } = await import("@/app/api/ai/close-day/route");
    state.wingMember = true; state.reserve = true; state.aiFail = true; state.refunds = 0;
    expect((await POST(req(body))).status).toBe(500);
    expect(state.refunds).toBe(1);
    state.reserve = false; state.refunds = 0;
    expect((await POST(req(body))).status).toBe(429);
    expect(state.refunds).toBe(0);
    state.aiFail = false; state.reserve = true;
  });
  it("429 over the daily limit, nothing written", async () => {
    state.reserve = false;
    const { POST } = await import("@/app/api/ai/close-day/route");
    expect((await POST(req(body))).status).toBe(429);
    expect(state.updates).toHaveLength(0);
  });
  it("ignores body userId/checkin.id: writes only caller's own check-in", async () => {
    const { POST } = await import("@/app/api/ai/close-day/route");
    const res = await POST(req(body));
    expect(res.status).toBe(200);
    expect(state.updates.map((u) => u.path)).toEqual(["wings/w1/checkins/alice_2026-12-09"]);
  });
  it("400 on malformed date", async () => {
    const { POST } = await import("@/app/api/ai/close-day/route");
    expect((await POST(req({ ...body, date: "../../x" }))).status).toBe(400);
  });
});

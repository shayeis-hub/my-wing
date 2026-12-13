import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const setDocMock = vi.fn(async () => {});
vi.mock("firebase/firestore", () => new Proxy({ setDoc: setDocMock, serverTimestamp: () => "TS", getDocs: async () => ({ docs: [] }) } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : k === "then" ? undefined : vi.fn(() => ({}))),
  has: () => true,
}));
vi.mock("@/lib/firebase/config", () => ({ db: {}, auth: { currentUser: { getIdToken: async () => "tok" } } }));

describe("firestore.ts wiring with the build flag", () => {
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 }));
  beforeEach(() => { vi.resetModules(); setDocMock.mockClear(); fetchSpy.mockClear(); vi.stubGlobal("fetch", fetchSpy); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("flag unset: saving, retrying and reading history make ZERO /api/v1 requests", async () => {
    const m = await import("@/lib/firebase/firestore");
    await m.saveWeightLog("w1", { userId: "alice", userName: "A", date: "2027-02-10", weightKg: 80 });
    expect(setDocMock).toHaveBeenCalledTimes(1);
    expect(await m.flushPendingWeights("alice")).toBe(0);
    const h = await m.getOwnWeightHistory(["w1"], "alice");
    expect(h.partial).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("flag on: save writes the wing doc and PUTs the stable id; history also reads the personal store", async () => {
    vi.stubEnv("NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE", "1");
    const m = await import("@/lib/firebase/firestore");
    await m.saveWeightLog("w1", { userId: "alice", userName: "A", date: "2027-02-10", weightKg: 80 });
    expect(setDocMock).toHaveBeenCalledTimes(1);
    const calls = fetchSpy.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0][0]).toBe("/api/v1/me/weights/legacy_w_w1_alice_2027-02-10");
    expect(calls[0][1].method).toBe("PUT");
    await m.getOwnWeightHistory(["w1"], "alice");
    expect(calls.some(([u, i]) => u.startsWith("/api/v1/me/weights?") && i.method === "GET")).toBe(true);
  });
  it("flag on and the API fails: the wing save is kept and a WeightPartialSaveError is thrown", async () => {
    vi.stubEnv("NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE", "1");
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 503 }));
    const m = await import("@/lib/firebase/firestore");
    await expect(m.saveWeightLog("w1", { userId: "alice", userName: "A", date: "2027-02-10", weightKg: 80 })).rejects.toBeInstanceOf(m.WeightPartialSaveError);
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });
  it("flag on and the personal read fails: history is returned from the wing but flagged partial", async () => {
    vi.stubEnv("NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE", "1");
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 500 }));
    const m = await import("@/lib/firebase/firestore");
    expect((await m.getOwnWeightHistory(["w1"], "alice")).partial).toBe(true);
  });
});

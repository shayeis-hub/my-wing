import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/firebase/config", () => ({ auth: { currentUser: { getIdToken: async () => "tok" } } }));
import { sharingV2, maskWingMembers, projMeals, projCheckins } from "@/lib/firebase/wingReads";

const wing: any = { id: "w1", members: [
  { uid: "me", displayName: "אני", photoURL: "pm" },
  { uid: "bob", displayName: "בוב", photoURL: "pb", stepsToday: 900 },
] };
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("sharing V2 client", () => {
  it("is off unless the flag is exactly 1", () => {
    expect(sharingV2(undefined)).toBe(false); expect(sharingV2("0")).toBe(false); expect(sharingV2("1")).toBe(true);
  });
  it("masks members from the server projection and drops unshared steps", async () => {
    vi.stubGlobal("fetch", reply(200, { items: [{ uid: "bob", displayName: "מישהו במבנה", photoURL: null, progressShared: false }] }));
    const w = await maskWingMembers(wing, "me");
    expect(w.members[0].displayName).toBe("אני");
    expect(w.members[1]).toMatchObject({ displayName: "מישהו במבנה", photoURL: undefined, stepsToday: undefined });
  });
  it("if the projection fails, other members become anonymous (raw names are never delivered)", async () => {
    vi.stubGlobal("fetch", reply(500, { message: "x" }));
    const w = await maskWingMembers(wing, "me");
    expect(JSON.stringify(w.members[1])).not.toContain("בוב");
    expect(w.members[1].displayName).toBe("מישהו במבנה");
  });
  it("meals get Timestamp-like createdAt and safe analysis defaults", async () => {
    vi.stubGlobal("fetch", reply(200, { items: [{ id: "m1", userId: "bob", createdAtMs: 5000, analysis: { description: "סלט", calories: 300 } }] }));
    const [m] = await projMeals("w1");
    expect(m.createdAt.toMillis()).toBe(5000); expect(m.createdAt.toDate().getTime()).toBe(5000);
    expect(m.analysis.items).toEqual([]); expect(m.analysis.protein).toBeUndefined(); expect(m.analysis.calories).toBe(300);
  });
  it("403 maps to permission-denied, and the wing id is encoded in the URL", async () => {
    const f = reply(403, { message: "Not a member" }); vi.stubGlobal("fetch", f);
    await expect(projCheckins("a/b", "2026-12-01", "2026-12-05")).rejects.toMatchObject({ code: "permission-denied" });
    expect((f.mock.calls[0] as any)[0]).toBe("/api/v1/wings/a%2Fb/checkins?from=2026-12-01&to=2026-12-05");
  });
});

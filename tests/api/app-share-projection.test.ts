import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { uid: string; fs: ReturnType<typeof makeFs> } = { uid: "alice", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/firebase/admin", () => {
  const firestore: any = () => st.fs.firestore();
  return { admin: { firestore }, getAdminApp: () => {} };
});

const ctx = { params: Promise.resolve({ id: "w1" }) };
const get = async (route: string, q = "", as = "alice") => {
  st.uid = as;
  const mod: any = await import(`@/app/api/v1/wings/[id]/${route}/route`);
  const r = await mod.GET(new Request(`http://x/api${q}`), ctx);
  return { status: r.status, j: await r.json() };
};
const share = (uid: string, s: object) => st.fs.data.set(`users/${uid}/clubPrefs/main`, { sharing: s });

beforeEach(() => {
  st.fs = makeFs();
  st.fs.data.set("wings/w1", { memberIds: ["alice", "bob"], members: [{ uid: "alice", displayName: "אליס", photoURL: "pa" }, { uid: "bob", displayName: "בוב", photoURL: "pb" }] });
  st.fs.data.set("wings/w1/meals/m1", { userId: "bob", userName: "בוב", wingId: "w1", mealType: "lunch", notes: "secret", imagePath: "meals/bob/x.jpg", analysis: { description: "סלט", calories: 300, protein: 9, healthScore: 8, tips: "t" }, createdAt: { seconds: 10 } });
  st.fs.data.set("wings/w1/meals/m2", { userId: "alice", userName: "אליס", wingId: "w1", mealType: "dinner", notes: "mine", analysis: { description: "פסטה", calories: 500, protein: 20 }, createdAt: { seconds: 5 } });
  st.fs.data.set("wings/w1/checkins/c1", { userId: "bob", userName: "בוב", wingId: "w1", date: "2026-12-16", steps: 4000, waterGlasses: 5, mood: 2, notes: "hard day", workout: { done: true }, createdAt: { seconds: 1 } });
  st.fs.data.set("wings/w1/steps/s1", { userId: "bob", userName: "בוב", wingId: "w1", date: "2026-12-16", steps: 4000, createdAt: { seconds: 1 } });
  st.fs.data.set("wings/w1/posts/p1", { userId: "bob", userName: "בוב", userPhotoURL: "pb", text: "שלום", createdAt: { seconds: 3 } });
});

describe("consent projections of a wing", () => {
  it("rejects non-members and anonymous", async () => {
    st.fs.data.set("wings/w2", { memberIds: ["zed"] });
    st.uid = "carol";
    const mod: any = await import("@/app/api/v1/wings/[id]/meals/route");
    expect((await mod.GET(new Request("http://x/api"), ctx)).status).toBe(403);
  });
  it("default: others' meals, check-ins and steps are hidden; own are complete", async () => {
    const m = (await get("meals")).j.items;
    expect(m.map((x: any) => x.id)).toEqual(["m2"]);
    expect(m[0].notes).toBe("mine");
    expect((await get("checkins", "?date=2026-12-16")).j.items).toEqual([]);
    expect((await get("steps", "?date=2026-12-16")).j.items).toEqual([]);
  });
  it("shareMeals: allow-listed fields only, no notes or macros, no photo without sharePhotos, anonymous name", async () => {
    share("bob", { shareMeals: true });
    const x = (await get("meals")).j.items.find((i: any) => i.id === "m1");
    expect(x.analysis).toEqual({ description: "סלט", calories: 300, healthScore: 8 });
    expect(x.userName).toBe("מישהו במבנה");
    expect(JSON.stringify(x)).not.toMatch(/secret|imagePath|protein|tips/);
  });
  it("photo only with shareMeals AND sharePhotos; name only with shareName", async () => {
    share("bob", { shareMeals: true, sharePhotos: true, shareName: true });
    const x = (await get("meals")).j.items.find((i: any) => i.id === "m1");
    expect(x.imagePath).toBe("meals/bob/x.jpg"); expect(x.userName).toBe("בוב");
    share("bob", { shareMeals: false, sharePhotos: true });
    expect((await get("meals")).j.items.map((i: any) => i.id)).toEqual(["m2"]);
  });
  it("shareProgress exposes steps and water but never mood, notes or workouts", async () => {
    share("bob", { shareProgress: true });
    const c = (await get("checkins", "?date=2026-12-16")).j.items[0];
    expect(c).toMatchObject({ steps: 4000, waterGlasses: 5, userName: "מישהו במבנה" });
    expect(JSON.stringify(c)).not.toMatch(/mood|hard day|workout/);
    expect((await get("steps", "?date=2026-12-16")).j.items).toHaveLength(1);
  });
  it("revoking takes effect on the next request", async () => {
    share("bob", { shareProgress: true });
    expect((await get("steps", "?date=2026-12-16")).j.items).toHaveLength(1);
    share("bob", { shareProgress: false });
    expect((await get("steps", "?date=2026-12-16")).j.items).toHaveLength(0);
  });
  it("posts stay visible but the author's identity follows shareName", async () => {
    let p = (await get("posts")).j.items[0];
    expect(p.text).toBe("שלום"); expect(p.userName).toBe("מישהו במבנה"); expect(p.userPhotoURL).toBeNull();
    share("bob", { shareName: true });
    p = (await get("posts")).j.items[0];
    expect(p.userName).toBe("בוב"); expect(p.userPhotoURL).toBe("pb");
  });
  it("members: names and photos hidden by default, own entry always shown", async () => {
    let m = (await get("members")).j.items;
    expect(m.find((x: any) => x.uid === "bob")).toMatchObject({ displayName: "מישהו במבנה", photoURL: null });
    expect(m.find((x: any) => x.uid === "alice")).toMatchObject({ displayName: "אליס", mine: true });
    share("bob", { shareName: true });
    m = (await get("members")).j.items;
    expect(m.find((x: any) => x.uid === "bob")).toMatchObject({ displayName: "בוב", photoURL: "pb" });
  });
  it("range queries work and are capped", async () => {
    share("bob", { shareProgress: true });
    expect((await get("steps", "?from=2026-12-01&to=2026-12-31")).j.items).toHaveLength(1);
    expect((await get("steps", "?from=2026-12-17&to=2026-12-31")).j.items).toHaveLength(0);
    expect((await get("checkins", "?from=2026-01-01&to=2026-12-31")).status).toBe(400);
    expect((await get("checkins", "?from=2026-12-10&to=2026-12-01")).status).toBe(400);
  });
  it("checkins/steps require a valid date", async () => {
    expect((await get("checkins")).status).toBe(400);
    expect((await get("steps", "?date=bad")).status).toBe(400);
  });
});

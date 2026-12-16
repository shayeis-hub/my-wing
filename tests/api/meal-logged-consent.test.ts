import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

const st: { fs: ReturnType<typeof makeFs>; sent: any[] } = { fs: makeFs(), sent: [] };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => "alice" }));
vi.mock("@/lib/server/notifyAuth", () => ({
  isWingMember: async () => ({ ok: true, memberIds: ["alice", "bob"] }),
  withinNotifyQuota: async () => true,
  clip: (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : ""),
  senderProfile: async () => ({ name: "אליס", gender: null }),
}));
vi.mock("@/lib/firebase/admin", () => {
  const firestore: any = () => st.fs.firestore();
  const admin: any = { firestore, messaging: () => ({ send: async (m: any) => { st.sent.push(m); } }) };
  return { admin, getAdminApp: () => {} };
});

const post = async () => (await import("@/app/api/notifications/meal-logged/route")).POST(
  new Request("http://x/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wingId: "w1" }) }) as any);
const setSharing = (s: object) => st.fs.data.set("users/alice/clubPrefs/main", { sharing: s });

beforeEach(() => {
  st.fs = makeFs(); st.sent = [];
  st.fs.data.set("users/bob", { fcmToken: "tok" });
});

describe("meal-logged respects the author's consent", () => {
  it("sends nothing when the author never saved preferences (default private)", async () => {
    const j = await (await post()).json();
    expect(j.sent).toBe(0); expect(st.sent).toHaveLength(0);
  });
  it("sends nothing when shareMeals is off, even if shareName is on", async () => {
    setSharing({ shareMeals: false, shareName: true });
    expect((await (await post()).json()).sent).toBe(0); expect(st.sent).toHaveLength(0);
  });
  it("with shareMeals only: anonymous text, no author in the link, no emoji", async () => {
    setSharing({ shareMeals: true });
    await post();
    const n = st.sent[0];
    expect(n.notification.title).toBe("נוספה ארוחה במבנה");
    expect(n.data.link).toBe("/meals");
    expect(JSON.stringify(n)).not.toMatch(/אליס|alice|\p{Extended_Pictographic}/u);
  });
  it("with shareMeals and shareName: names the author", async () => {
    setSharing({ shareMeals: true, shareName: true });
    await post();
    expect(st.sent[0].notification.title).toContain("אליס");
  });
});

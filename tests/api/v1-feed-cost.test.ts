import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeFs } from "./fakefs";

let st: { uid: string; fs: ReturnType<typeof makeFs> } = { uid: "u0", fs: makeFs() };
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => st.uid }));
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  return { admin: { firestore }, getAdminApp: () => {} };
});
beforeEach(() => { st.fs = makeFs(); });

const today = new Date().toISOString().slice(0, 10);
function seed(n: number, share: boolean) {
  const ids = Array.from({ length: n }, (_, i) => "u" + i);
  st.fs.data.set("wings/w", { memberIds: ids, members: ids.map((u) => ({ uid: u, displayName: u })) });
  for (const u of ids) {
    st.fs.data.set(`users/${u}/clubPrefs/main`, { sharing: { shareMeals: share, shareProgress: share, shareName: share } });
    for (let i = 0; i < 12; i++) st.fs.data.set(`users/${u}/trackMeals/m${i}`, { occurredAt: `2026-12-0${(i % 9) + 1}T10:00:00Z`, mealType: "lunch", mealDate: "2026-12-01", description: "x", calories: 1 });
    for (let i = 0; i < 7; i++) st.fs.data.set(`users/${u}/trackCheckins/2026-12-0${i + 1}`, { localDate: `2026-12-0${i + 1}` });
    st.fs.data.set(`users/${u}/trackCheckins/${today}`, { localDate: today });
    st.fs.data.set(`users/${u}/trackActivity/${today}_manual`, { localDate: today, source: "manual", steps: 1 });
  }
}
async function feedReads(n: number, share: boolean) {
  seed(n, share); st.fs.stats.reads = 0;
  const { GET } = await import("@/app/api/v1/wings/[id]/feed/route");
  const r = await GET(new Request("http://x/api/v1/wings/w/feed"), { params: Promise.resolve({ id: "w" }) });
  expect(r.status).toBe(200);
  return st.fs.stats.reads;
}

describe("feed read cost (Firestore document reads per request)", () => {
  it("measures a full wing; all members sharing everything is the worst case", async () => {
    const rows: string[] = [];
    for (const n of [5, 20, 30]) {
      const worst = await feedReads(n, true); st = { ...st, fs: makeFs() };
      const none = await feedReads(n, false);
      rows.push(`members=${n} worst(all share)=${worst} reads, nobody shares=${none} reads`);
      expect(worst).toBeLessThanOrEqual(1 + n * 26);
    }
    console.log("FEED_COST\n" + rows.join("\n"));
  });
});

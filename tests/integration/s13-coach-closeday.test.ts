import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import * as realAdmin from "firebase-admin";

// Real route code against the Firestore EMULATOR (synthetic data only). Auth, limits and the AI provider are mocked.
const state = { uid: "coach" as string | null, aiArgs: null as any };
vi.mock("@/lib/firebase/admin", () => ({ admin: realAdmin, getAdminApp: () => { if (!realAdmin.apps.length) realAdmin.initializeApp({ projectId: "demo-wingpact-test" }); } }));
vi.mock("@/lib/server/auth", () => ({ getUidFromRequest: async () => state.uid }));
vi.mock("@/lib/server/imageUrl", () => ({ docMediaPath: () => null }));
vi.mock("@/lib/server/media", () => ({ signPath: async () => ({ url: "x", expiresAt: 0 }) }));
vi.mock("@/lib/server/limits", () => ({ getLimits: async () => ({ closeDay: 5 }), reserveUsage: async () => true, makeRefund: () => async () => true }));
vi.mock("@/lib/ai/claude", () => ({ generatePersonalDaySummary: async (a: any) => { state.aiArgs = a; return { summary: "MOCK", insights: [], tip: "t" }; } }));
vi.mock("@/lib/server/notifyAuth", () => ({ isWingMember: async () => ({ ok: true }) }));

import { NextRequest } from "next/server";
import { GET as clientData } from "@/app/api/coach/client-data/route";
import { GET as status } from "@/app/api/coach/status/route";
import { POST as closeDay } from "@/app/api/ai/close-day/route";
import { getCoachClientStatuses } from "@/lib/server/coachStatus";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const yday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() - 86400000));
let db: FirebaseFirestore.Firestore;
const get = (url: string) => new NextRequest(`http://x${url}`);

beforeAll(() => { if (!realAdmin.apps.length) realAdmin.initializeApp({ projectId: "demo-wingpact-test" }); db = realAdmin.firestore(); });
beforeEach(async () => {
  state.uid = "coach"; state.aiArgs = null;
  const batch = db.batch();
  batch.set(db.doc("users/coach"), { accountType: "business", displayName: "C", coach: { active: true } });
  batch.set(db.doc("users/cl1"), { displayName: "Client1", coachAccess: { coachId: "coach", wingId: "w1", active: true }, profile: { targetWeightKg: 70, heightCm: 170 } });
  batch.set(db.doc("users/other"), { displayName: "Other" });
  batch.set(db.doc("wings/w1"), { ownerId: "coach", memberIds: ["coach", "cl1"], members: [{ uid: "cl1", displayName: "Client1" }], name: "W", isPrivateCoachWing: true });
  // legacy check-in still carries weightKg 99 (must be ignored); the owner-only log says 80.5
  batch.set(db.doc(`wings/w1/checkins/cl1_${today}`), { userId: "cl1", date: today, waterGlasses: 1, weightKg: 99 });
  batch.set(db.doc(`wings/w1/weightLogs/cl1_${today}`), { userId: "cl1", date: today, weightKg: 80.5 });
  batch.set(db.doc(`wings/w1/weightLogs/cl1_${yday}`), { userId: "cl1", date: yday, weightKg: 81.5 });
  await batch.commit();
});

describe("S-13 step 2: coach views and close-day (emulator, synthetic)", () => {
  it("client-data: weight comes from weightLogs, never the legacy check-in value", async () => {
    const r = await clientData(get(`/api/coach/client-data?clientId=cl1&days=7`));
    expect(r.status).toBe(200);
    const j: any = await r.json();
    const day = j.days.find((d: any) => d.date === today);
    expect(day.weightKg).toBe(80.5);
    expect(JSON.stringify(j)).not.toContain("99");
  });
  it("status: weight and change come from weightLogs", async () => {
    const r = await status(get("/api/coach/status"));
    expect(r.status).toBe(200);
    const c: any = (await r.json()).clients.find((x: any) => x.uid === "cl1" || x.clientId === "cl1") ?? (await Promise.resolve(null));
    const s = JSON.stringify(c);
    expect(s).toContain("80.5");
    expect(s).not.toContain("99");
  });
  it("authorization: non-coach, other coach, unrelated client, revoked coachAccess, expired plan", async () => {
    state.uid = "other"; expect((await clientData(get(`/api/coach/client-data?clientId=cl1`))).status).toBe(403);
    state.uid = "coach"; expect((await clientData(get(`/api/coach/client-data?clientId=other`))).status).toBe(403);
    await db.doc("users/cl1").update({ "coachAccess.active": false });
    expect((await clientData(get(`/api/coach/client-data?clientId=cl1`))).status).toBe(403);
    await db.doc("users/cl1").update({ "coachAccess.active": true });
    await db.doc("users/coach").update({ "coach.active": false });
    expect((await clientData(get(`/api/coach/client-data?clientId=cl1`))).status).toBe(403);
    expect((await status(get("/api/coach/status"))).status).toBe(403);
    state.uid = null; expect((await status(get("/api/coach/status"))).status).toBe(401);
  });
  it("B-7: revoked coachAccess removes the client from the status list immediately", async () => {
    await db.doc("users/cl1").update({ "coachAccess.active": false });
    const j: any = await (await status(get("/api/coach/status"))).json();
    expect(JSON.stringify(j)).not.toContain("80.5");
    expect(j.clients.length).toBe(0);
    await db.doc("users/cl1").update({ "coachAccess.active": true, "coachAccess.coachId": "someoneelse" });
    expect((await (await status(get("/api/coach/status"))).json() as any).clients.length).toBe(0);
  });
  it("close-day (mock AI): uses the owner's weight log and writes no weightKg", async () => {
    state.uid = "cl1";
    const body = { wingId: "w1", date: today, checkin: { userName: "Client1", waterGlasses: 1, weightKg: 99 }, lang: "he" };
    const r = await closeDay(new NextRequest("http://x/api/ai/close-day", { method: "POST", body: JSON.stringify(body) }));
    expect(r.status).toBe(200);
    expect(state.aiArgs.weightKg).toBe(80.5);
    const hist = JSON.stringify(state.aiArgs.history ?? []);
    expect(hist).not.toContain("99");
    const doc = (await db.doc(`wings/w1/checkins/cl1_${today}`).get()).data()!;
    expect(doc.daySummary?.summary).toBe("MOCK");
  });

  const states: [string, any, boolean, boolean][] = [
    // [label, coachAccess, legacy, expectedVisible]
    ["valid", { coachId: "coach", active: true }, false, true],
    ["valid + legacy", { coachId: "coach", active: true }, true, true],
    ["revoked", { coachId: "coach", active: false }, false, false],
    ["revoked + legacy", { coachId: "coach", active: false }, true, false],
    ["other coach", { coachId: "other", active: true }, false, false],
    ["other coach + legacy", { coachId: "other", active: true }, true, false],
    ["corrupt", { coachId: 7, active: "x" }, false, false],
    ["corrupt + legacy", { coachId: 7, active: "x" }, true, false],
    ["missing", null, false, false],
    ["missing + legacy", null, true, true],
  ];
  for (const [label, ca, legacy, visible] of states) {
    it(`link matrix [${label}]: status list, daily-push digest source and client-data agree (visible=${visible})`, async () => {
      if (ca === null) await db.doc("users/cl1").update({ coachAccess: realAdmin.firestore.FieldValue.delete() });
      else await db.doc("users/cl1").update({ coachAccess: ca });
      if (legacy) process.env.COACH_LINK_LEGACY = "1"; else delete process.env.COACH_LINK_LEGACY;
      try {
        const st: any = await (await status(get("/api/coach/status"))).json();
        expect(st.clients.length === 1, "status list").toBe(visible);
        const digestSrc = await getCoachClientStatuses("coach"); // same function the daily push cron uses
        expect(digestSrc.clients.length === 1, "daily push digest").toBe(visible);
        expect((await clientData(get("/api/coach/client-data?clientId=cl1&days=7"))).status === 200, "client-data").toBe(visible);
      } finally { delete process.env.COACH_LINK_LEGACY; }
    });
  }
});

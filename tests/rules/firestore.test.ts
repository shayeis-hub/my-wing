import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import { assertFails, assertSucceeds, RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, serverTimestamp, updateDoc } from "firebase/firestore";
import { makeEnv, signupDoc } from "./helpers";

let env: RulesTestEnvironment;
beforeAll(async () => { env = await makeEnv(); });
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "wings/w1"), { ownerId: "owner", memberIds: ["owner", "alice"], name: "W" });
    await setDoc(doc(db, "users/alice"), { uid: "alice", wingId: "w1", wingIds: ["w1"] });
  });
});
const as = (uid: string, email = `${uid}@x.com`) => env.authenticatedContext(uid, { email }).firestore();

describe("S-03 users create", () => {
  it("allows the exact signup doc (personal and business)", async () => {
    await assertSucceeds(setDoc(doc(as("u1"), "users/u1"), signupDoc("u1", "u1@x.com", serverTimestamp())));
    await assertSucceeds(setDoc(doc(as("u2"), "users/u2"), signupDoc("u2", "u2@x.com", serverTimestamp(), "business")));
  });
  it("allows a null email (provider without email)", async () => {
    const db = env.authenticatedContext("u3").firestore();
    await assertSucceeds(setDoc(doc(db, "users/u3"), signupDoc("u3", null as any, serverTimestamp())));
  });
  for (const [k, v] of Object.entries({
    subscription: { plan: "premium" }, coachAccess: { active: true }, bookAccess: { active: true },
    coach: { active: true, plan: "unlimited" }, trophies: ["x"], wingIds: ["w1"], trialStartsAt: new Date(),
    role: "admin", viewOnlyAck: true, fcmToken: "t",
  })) {
    it(`denies privileged field ${k}`, async () => {
      await assertFails(setDoc(doc(as("u1"), "users/u1"), { ...signupDoc("u1", "u1@x.com", serverTimestamp()), [k]: v }));
    });
  }
  it("denies foreign uid, mismatched email, wrong createdAt, bad accountType, preset wingId, extra profile key", async () => {
    await assertFails(setDoc(doc(as("u1"), "users/other"), signupDoc("other", "u1@x.com", serverTimestamp())));
    await assertFails(setDoc(doc(as("u1"), "users/u1"), signupDoc("u1", "evil@x.com", serverTimestamp())));
    await assertFails(setDoc(doc(as("u1"), "users/u1"), signupDoc("u1", "u1@x.com", new Date("2020-01-01"))));
    await assertFails(setDoc(doc(as("u1"), "users/u1"), signupDoc("u1", "u1@x.com", serverTimestamp(), "admin")));
    await assertFails(setDoc(doc(as("u1"), "users/u1"), { ...signupDoc("u1", "u1@x.com", serverTimestamp()), wingId: "w1" }));
    const d: any = signupDoc("u1", "u1@x.com", serverTimestamp()); d.profile.isPremium = true;
    await assertFails(setDoc(doc(as("u1"), "users/u1"), d));
  });
  it("still denies self-update of privileged fields (regression)", async () => {
    await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), "users/u1"), { uid: "u1" }); });
    await assertFails(updateDoc(doc(as("u1"), "users/u1"), { subscription: { plan: "premium" } }));
    await assertSucceeds(updateDoc(doc(as("u1"), "users/u1"), { fcmToken: "t" }));
  });
});

describe("S-02 wings", () => {
  it("denies client-created wing with arbitrary members", async () => {
    await assertFails(setDoc(doc(as("evil"), "wings/fake"), { ownerId: "evil", memberIds: ["evil", "victim"] }));
  });
  it("members still read and update activeChallenge", async () => {
    await assertSucceeds(getDoc(doc(as("alice"), "wings/w1")));
    await assertSucceeds(updateDoc(doc(as("alice"), "wings/w1"), { activeChallenge: "c1" }));
    await assertFails(updateDoc(doc(as("alice"), "wings/w1"), { memberIds: ["alice", "x"] }));
  });
  it("non-member cannot read", async () => { await assertFails(getDoc(doc(as("evil"), "wings/w1"))); });
});

describe("S-04 dailyUsage", () => {
  it("owner reads, nobody writes from client", async () => {
    await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), "users/alice/dailyUsage/2026-12-09"), { mealPhotos: 3 }); });
    await assertSucceeds(getDoc(doc(as("alice"), "users/alice/dailyUsage/2026-12-09")));
    await assertFails(setDoc(doc(as("alice"), "users/alice/dailyUsage/2026-12-09"), { mealPhotos: 0 }));
    await assertFails(getDoc(doc(as("evil"), "users/alice/dailyUsage/2026-12-09")));
  });
});

describe("S-11 steps / weightLogs membership", () => {
  for (const coll of ["steps", "weightLogs"]) {
    it(`${coll}: member can log own, non-member cannot`, async () => {
      await assertSucceeds(setDoc(doc(as("alice"), `wings/w1/${coll}/a1`), { userId: "alice" }));
      await assertFails(setDoc(doc(as("evil"), `wings/w1/${coll}/e1`), { userId: "evil" }));
      await assertFails(setDoc(doc(as("alice"), `wings/w1/${coll}/a2`), { userId: "owner" }));
    });
  }
});

describe("config/limits is not client accessible", () => {
  it("denies read and write", async () => {
    await assertFails(getDoc(doc(as("alice"), "config/limits")));
    await assertFails(setDoc(doc(as("alice"), "config/limits"), { free: { mealPhotos: 999 } }));
  });
});

describe("M3 club preferences / consent log are server-only", () => {
  it("the owner can neither read nor write clubPrefs or consents; others neither", async () => {
    for (const p of ["users/alice/clubPrefs/main", "users/alice/consents/c1"]) {
      await assertFails(getDoc(doc(as("alice"), p)));
      await assertFails(setDoc(doc(as("alice"), p), { revision: 1 }));
      await assertFails(setDoc(doc(as("mallory"), p), { revision: 1 }));
    }
  });
});

describe("M4 personal tracking collections are server-only", () => {
  it("neither the owner nor anyone else can read or write them from a client", async () => {
    for (const c of ["trackMeals", "trackCheckins", "trackWeights", "trackActivity"]) {
      const p = `users/alice/${c}/x1`;
      await assertFails(getDoc(doc(as("alice"), p)));
      await assertFails(setDoc(doc(as("alice"), p), { weightKg: 70 }));
      await assertFails(getDoc(doc(as("bob"), p)));
      await assertFails(setDoc(doc(as("bob"), p), { weightKg: 70 }));
    }
  });
});

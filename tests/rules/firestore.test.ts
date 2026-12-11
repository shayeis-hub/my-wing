import { describe, it, beforeAll, afterAll, beforeEach, expect } from "vitest";
import { assertFails, assertSucceeds, RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, getDocs, query, where, orderBy, collection, collectionGroup, serverTimestamp, updateDoc, deleteDoc } from "firebase/firestore";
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

describe("S-13 step 1: weight logs are private (direct Firebase SDK access)", () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "wings/w1/weightLogs/alice_2026-12-01"), { userId: "alice", userName: "A", date: "2026-12-01", weightKg: 71.2 });
      await setDoc(doc(db, "wings/w1/weightLogs/alice_2026-12-02"), { userId: "alice", userName: "A", date: "2026-12-02", weightKg: 71.0 });
      await setDoc(doc(db, "wings/w1/weightLogs/owner_2026-12-01"), { userId: "owner", userName: "O", date: "2026-12-01", weightKg: 90 });
      await setDoc(doc(db, "wings/w1/checkins/alice_2026-12-01"), { userId: "alice", date: "2026-12-01", mood: 4 });
    });
  });
  const logs = (uid: string, wing = "w1") => collection(as(uid), `wings/${wing}/weightLogs`);

  it("the owner can read their own entries, by id and with the app's own query", async () => {
    await assertSucceeds(getDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-01")));
    const r = await assertSucceeds(getDocs(query(logs("alice"), where("userId", "==", "alice"), orderBy("date", "asc"))));
    if (r.size !== 2) throw new Error("expected 2 own logs, got " + r.size);
  });
  it("a wing-mate cannot read another member's entry, list the collection, filter by that member, or use a collection-group query", async () => {
    await assertFails(getDoc(doc(as("owner"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertFails(getDocs(logs("owner")));
    await assertFails(getDocs(query(logs("owner"), where("userId", "==", "alice"))));
    await assertFails(getDocs(query(collectionGroup(as("owner"), "weightLogs"))));
  });
  it("strangers (not in the wing) cannot read either", async () => {
    await assertFails(getDoc(doc(as("evil"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertFails(getDocs(query(logs("evil"), where("userId", "==", "alice"))));
  });
  it("a member who LEFT the wing keeps access to their own history, and nobody gains access to it", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "wings/w1"), { ownerId: "owner", memberIds: ["owner"], name: "W" }); });
    await assertSucceeds(getDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertSucceeds(getDocs(query(logs("alice"), where("userId", "==", "alice"))));
    await assertFails(getDoc(doc(as("owner"), "wings/w1/weightLogs/alice_2026-12-01")));
  });
  it("a member who SWITCHED wings: old history stays readable by them, not by the old wing; the new wing sees nothing", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "wings/w1"), { ownerId: "owner", memberIds: ["owner"], name: "W1" });
      await setDoc(doc(db, "wings/w2"), { ownerId: "carol", memberIds: ["carol", "alice"], name: "W2" });
    });
    await assertSucceeds(getDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertFails(getDoc(doc(as("owner"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertFails(getDoc(doc(as("carol"), "wings/w1/weightLogs/alice_2026-12-01")));
    await assertFails(getDocs(logs("carol", "w2")));
  });
  it("legitimate writes still work: log own weight, update it, delete it; cannot write as someone else", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-03"), { userId: "alice", userName: "A", date: "2026-12-03", weightKg: 70.5 }));
    await assertSucceeds(updateDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-03"), { weightKg: 70.4 }));
    await assertSucceeds(deleteDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-03")));
    await assertFails(setDoc(doc(as("alice"), "wings/w1/weightLogs/x"), { userId: "owner", date: "2026-12-03", weightKg: 1 }));
  });
  it("UNCHANGED by step 1 (so existing screens keep working): wing-mates still read check-ins, own check-in readable", async () => {
    await assertSucceeds(getDoc(doc(as("owner"), "wings/w1/checkins/alice_2026-12-01")));
    await assertSucceeds(getDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-01")));
  });
});

describe("S-13 step 2 compatibility: a stale tab that still writes weightKg to its check-in", () => {
  it("the whole check-in save still succeeds (no data loss, no broken save); step 3 must keep that property", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-02"), {
      userId: "alice", date: "2026-12-02", mood: 4, waterGlasses: 2, weightKg: 81.2, workouts: [],
    }));
    const snap = await assertSucceeds(getDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-02")));
    expect(snap.data()?.waterGlasses).toBe(2);
  });
});

describe("B-2: own weight history survives leaving a wing (owner-only read needs no membership)", () => {
  it("a former member can still query their own entries; nobody else can", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "wings/wOld"), { ownerId: "owner", memberIds: ["owner"] });
      await setDoc(doc(db, "wings/wOld/weightLogs/alice_2026-12-01"), { userId: "alice", date: "2026-12-01", weightKg: 80 });
    });
    const own = await assertSucceeds(getDocs(query(collection(as("alice"), "wings/wOld/weightLogs"), where("userId", "==", "alice"))));
    expect(own.size).toBe(1);
    await assertFails(getDocs(query(collection(as("bob"), "wings/wOld/weightLogs"), where("userId", "==", "alice"))));
  });
});

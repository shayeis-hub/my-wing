import { describe, it, beforeAll, afterAll, beforeEach, expect } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, updateDoc, arrayUnion } from "firebase/firestore";
import { readFileSync } from "fs";

// DRAFT S-13 step 3 rules (docs/drafts) - proves the rule rejects NEW weightKg without breaking anything else.
let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: "demo-wingpact-step3", firestore: { rules: readFileSync("docs/drafts/firestore.rules.S13-step3-DRAFT", "utf8"), host: "127.0.0.1", port: 8080 } });
});
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "wings/w1"), { ownerId: "owner", memberIds: ["owner", "alice", "bob"] });
    await setDoc(doc(db, "wings/w1/checkins/alice_2026-12-01"), { userId: "alice", date: "2026-12-01", waterGlasses: 1, weightKg: 80 }); // legacy doc
  });
});
const as = (u: string) => env.authenticatedContext(u).firestore();

describe("S-13 step 3 DRAFT rule", () => {
  it("rejects a NEW check-in carrying weightKg (stale tab) but accepts the same save without it", async () => {
    const d = { userId: "alice", date: "2026-12-02", waterGlasses: 2, mood: 4, notes: "n", workouts: [] };
    await assertFails(setDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-02"), { ...d, weightKg: 81 }));
    await assertSucceeds(setDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-02"), d));
    expect((await getDoc(doc(as("alice"), "wings/w1/checkins/alice_2026-12-02"))).data()?.notes).toBe("n");
  });
  it("rejects changing a legacy weightKg, allows re-saving without it (the scrub path) and with the unchanged value", async () => {
    const ref = doc(as("alice"), "wings/w1/checkins/alice_2026-12-01");
    await assertFails(setDoc(ref, { userId: "alice", date: "2026-12-01", waterGlasses: 1, weightKg: 99 }));
    await assertSucceeds(setDoc(ref, { userId: "alice", date: "2026-12-01", waterGlasses: 3, weightKg: 80 }));
    await assertSucceeds(setDoc(ref, { userId: "alice", date: "2026-12-01", waterGlasses: 3 }));
  });
  it("wing-mates can still add encouragements/reactions to a legacy doc that holds weightKg", async () => {
    await assertSucceeds(updateDoc(doc(as("bob"), "wings/w1/checkins/alice_2026-12-01"), { encouragements: arrayUnion({ id: "e1", text: "go" }) }));
  });
  it("other collections are unaffected (weight logs still writable by the owner)", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "wings/w1/weightLogs/alice_2026-12-03"), { userId: "alice", date: "2026-12-03", weightKg: 79 }));
  });
});

describe("S-13 step 3 DRAFT rule - existing documents", () => {
  it("cannot ADD weightKg to an existing doc that has none (update or merge)", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "wings/w1/checkins/alice_2026-12-05"), { userId: "alice", date: "2026-12-05", waterGlasses: 1 }); });
    const ref = doc(as("alice"), "wings/w1/checkins/alice_2026-12-05");
    await assertFails(updateDoc(ref, { weightKg: 80 }));
    await assertFails(setDoc(ref, { weightKg: 80 }, { merge: true }));
    await assertSucceeds(updateDoc(ref, { waterGlasses: 4, mood: 3 }));
  });
  it("historical doc still holding weightKg: legitimate update of OTHER fields works, value unchanged; changing it fails; removing it works", async () => {
    const ref = doc(as("alice"), "wings/w1/checkins/alice_2026-12-01");
    await assertSucceeds(updateDoc(ref, { waterGlasses: 7, notes: "ok" }));
    expect((await getDoc(ref)).data()?.weightKg).toBe(80);
    await assertFails(updateDoc(ref, { weightKg: 81 }));
    const { deleteField } = await import("firebase/firestore");
    await assertSucceeds(updateDoc(ref, { weightKg: deleteField() }));
    await assertFails(updateDoc(ref, { weightKg: 80 }));
  });
});

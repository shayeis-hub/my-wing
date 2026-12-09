import { initializeTestEnvironment, RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import { setLogLevel } from "firebase/firestore";

setLogLevel("error");
// Always a demo-* project: the emulator can never reach a real Firebase project.
export async function makeEnv(): Promise<RulesTestEnvironment> {
  return initializeTestEnvironment({
    projectId: "demo-wingpact-test",
    firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
    storage: { rules: readFileSync("storage.rules", "utf8"), host: "127.0.0.1", port: 9199 },
  });
}

/** The exact doc createUserDoc() in lib/firebase/auth.ts writes. */
export const signupDoc = (uid: string, email: string, ts: unknown, accountType = "personal") => ({
  uid, email, displayName: "Test", photoURL: null, wingId: null, accountType,
  profile: { age: 0, heightCm: 0, weightKg: 0, targetWeightKg: 0, gender: "male", activityLevel: "moderate", dailyCalorieTarget: 2000 },
  createdAt: ts,
});

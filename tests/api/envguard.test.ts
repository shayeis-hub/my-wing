import { describe, it, expect } from "vitest";
import { assertSafeFirebaseTarget, PROD_FIREBASE_PROJECT_ID as P } from "@/lib/firebase/admin";

describe("environment isolation guard", () => {
  it("blocks prod project in preview / development / local / CI", () => {
    for (const env of [{ VERCEL_ENV: "preview" }, { VERCEL_ENV: "development" }, {}, { CI: "true" }]) {
      expect(() => assertSafeFirebaseTarget(P, env as any)).toThrow();
    }
  });
  it("allows prod in production deployment, emulator, explicit override", () => {
    expect(() => assertSafeFirebaseTarget(P, { VERCEL_ENV: "production" } as any)).not.toThrow();
    expect(() => assertSafeFirebaseTarget(P, { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" } as any)).not.toThrow();
    expect(() => assertSafeFirebaseTarget(P, { ALLOW_PROD_FIREBASE: "1" } as any)).not.toThrow();
  });
  it("never blocks other projects (staging / demo)", () => {
    expect(() => assertSafeFirebaseTarget("wingpact-staging", {} as any)).not.toThrow();
    expect(() => assertSafeFirebaseTarget("demo-x", { VERCEL_ENV: "preview" } as any)).not.toThrow();
  });
});

import { assertSafeClientTarget } from "@/lib/firebase/targets";
describe("client-side isolation guard", () => {
  it("blocks prod project when the block flag is set (preview/dev)", () => {
    expect(() => assertSafeClientTarget(P, { NEXT_PUBLIC_BLOCK_PROD_FIREBASE: "1" })).toThrow();
  });
  it("production (flag absent) and other projects are unaffected; emulator override allowed", () => {
    expect(() => assertSafeClientTarget(P, {})).not.toThrow();
    expect(() => assertSafeClientTarget("wingpact-staging", { NEXT_PUBLIC_BLOCK_PROD_FIREBASE: "1" })).not.toThrow();
    expect(() => assertSafeClientTarget(P, { NEXT_PUBLIC_BLOCK_PROD_FIREBASE: "1", NEXT_PUBLIC_FIREBASE_USE_EMULATOR: "1" })).not.toThrow();
  });
});

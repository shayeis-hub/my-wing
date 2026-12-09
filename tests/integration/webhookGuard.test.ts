import { describe, it, expect, beforeAll } from "vitest";
import * as admin from "firebase-admin";
import { claimEvent, completeEvent, releaseEvent } from "@/lib/server/webhookGuard";

let db: FirebaseFirestore.Firestore;
beforeAll(() => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  db = admin.initializeApp({ projectId: "demo-wingpact-test" }, "wh").firestore();
});
const user = (id: string) => db.doc(`users/${id}`);

describe("webhook idempotency + ordering (emulator)", () => {
  it("duplicate delivery of a processed event is skipped", async () => {
    const u = user("dup"); await u.set({});
    const a = await claimEvent(db, "rc", "e1", u, 1000, "RENEWAL");
    expect(a.result).toBe("process");
    await completeEvent(a.ledger, u, 1000);
    expect((await claimEvent(db, "rc", "e1", u, 1000, "RENEWAL")).result).toBe("duplicate");
  });
  it("concurrent delivery while processing is skipped (in-flight)", async () => {
    const u = user("conc"); await u.set({});
    const [x, y] = await Promise.all([claimEvent(db, "rc", "e2", u, 1, "RENEWAL"), claimEvent(db, "rc", "e2", u, 1, "RENEWAL")]);
    expect([x.result, y.result].sort()).toEqual(["in-flight", "process"]);
  });
  it("failed processing is released so the provider retry is processed", async () => {
    const u = user("fail"); await u.set({});
    const a = await claimEvent(db, "rc", "e3", u, 5, "RENEWAL");
    await releaseEvent(a.ledger);
    expect((await claimEvent(db, "rc", "e3", u, 5, "RENEWAL")).result).toBe("process");
  });
  it("an older EXPIRATION arriving after a newer RENEWAL is stale", async () => {
    const u = user("order"); await u.set({});
    const renew = await claimEvent(db, "rc", "e4", u, 2000, "RENEWAL");
    await completeEvent(renew.ledger, u, 2000);
    expect((await claimEvent(db, "rc", "e5", u, 1000, "EXPIRATION")).result).toBe("stale");
    expect((await claimEvent(db, "rc", "e6", u, 3000, "EXPIRATION")).result).toBe("process");
  });
  it("events without an id still process (cannot dedupe)", async () => {
    expect((await claimEvent(db, "rc", undefined, user("noid"), 1, "RENEWAL")).result).toBe("process");
  });
});

import { describe, it, expect, beforeAll } from "vitest";
import * as admin from "firebase-admin";
import { backfillImagePaths, rotateDownloadTokens } from "@/lib/server/mediaMigration";

// Runs only against emulators (projectId demo-*). Synthetic data only.
const B = "demo-wingpact-test.appspot.com";
let db: FirebaseFirestore.Firestore; let bucket: any;
beforeAll(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9199";
  const app = admin.initializeApp({ projectId: "demo-wingpact-test", storageBucket: B }, "mig");
  db = app.firestore(); bucket = app.storage().bucket();
  const url = (p: string) => `https://firebasestorage.googleapis.com/v0/b/${B}/o/${encodeURIComponent(p)}?alt=media&token=t`;
  await db.doc("wings/w1/meals/a").set({ userId: "u1", imageURL: url("meals/u1/a.jpg") });
  await db.doc("wings/w1/meals/b").set({ userId: "u1", imagePath: "meals/u1/b.jpg" });
  await db.doc("wings/w1/posts/c").set({ userId: "u2", imageURL: url("posts/u2/c.jpg") });
  await db.doc("wings/w1/meals/forged").set({ userId: "u3", imageURL: url("meals/u1/a.jpg") });
  await db.doc("wings/w1/meals/noimg").set({ userId: "u1" });
  await bucket.file("meals/u1/a.jpg").save("x", { metadata: { metadata: { firebaseStorageDownloadTokens: "tok" } } });
});

describe("media migration (emulator)", () => {
  it("rotate refuses while backfill is incomplete", async () => {
    await expect(rotateDownloadTokens(db, bucket, true)).rejects.toThrow(/Backfill incomplete/);
  });
  it("backfill dry-run changes nothing and reports the forged doc as unparseable", async () => {
    const r = await backfillImagePaths(db, B, false);
    expect(r.updated).toBe(0);
    expect(r.unparseable).toEqual(["wings/w1/meals/forged"]);
    expect((await db.doc("wings/w1/meals/a").get()).data()!.imagePath).toBeUndefined();
  });
  it("backfill apply sets imagePath only", async () => {
    await db.doc("wings/w1/meals/forged").delete();
    const r = await backfillImagePaths(db, B, true);
    expect(r.updated).toBe(2);
    const a = (await db.doc("wings/w1/meals/a").get()).data()!;
    expect(a.imagePath).toBe("meals/u1/a.jpg");
    expect(a.imageURL).toContain("token=t"); // legacy field untouched
  });
  it("rotate dry-run keeps tokens; apply clears them (fake bucket: the Storage emulator does not honour null-deletes)", async () => {
    const calls: any[] = [];
    const mk = (name: string, tok?: string) => ({ name, metadata: { metadata: tok ? { firebaseStorageDownloadTokens: tok } : {} }, setMetadata: async (m: any) => { calls.push([name, m]); } });
    const fake: any = { getFiles: async ({ prefix }: any) => [prefix === "meals/" ? [mk("meals/u1/a.jpg", "t1"), mk("meals/u1/b.jpg")] : [mk("posts/u2/c.jpg", "t2")]] };
    const d = await rotateDownloadTokens(db, fake, false);
    expect(d).toEqual({ files: 3, withToken: 2, rotated: 0 }); expect(calls).toHaveLength(0);
    const r = await rotateDownloadTokens(db, fake, true);
    expect(r.rotated).toBe(2);
    expect(calls.map((c) => c[0]).sort()).toEqual(["meals/u1/a.jpg", "posts/u2/c.jpg"]);
    expect(calls[0][1]).toEqual({ metadata: { firebaseStorageDownloadTokens: null } });
  });
});

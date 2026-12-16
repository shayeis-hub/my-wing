import { describe, it, expect, vi, beforeEach } from "vitest";

const db: Record<string, any> = {};
vi.mock("@/lib/firebase/admin", () => ({
  getAdminApp: () => {},
  admin: { firestore: () => ({ doc: (p: string) => ({ get: async () => ({ exists: p in db, data: () => db[p] }) }) }) },
}));
vi.mock("@/lib/server/coachMenu", () => ({
  storageBucket: () => ({ file: (p: string) => ({ getSignedUrl: async (o: any) => [`https://signed/${p}?exp=${o.expires}`] }) }),
}));

import { authorizeMedia, signPath, MEDIA_URL_TTL_SECONDS } from "@/lib/server/media";

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  db["wings/w1"] = { memberIds: ["owner", "mate"] };
  db["users/owner"] = { coachAccess: { active: true, coachId: "coach" } };
  db["users/owner/clubPrefs/main"] = { sharing: { shareMeals: true, sharePhotos: true } };
  db["wings/w1/meals/m1"] = { userId: "owner", imagePath: "meals/owner/a.jpg" };
  db["wings/w1/meals/m2"] = { userId: "owner", imagePath: "meals/owner/b.jpg", visibility: "private" };
  db["wings/w1/meals/legacy"] = { userId: "owner", imageURL: "https://firebasestorage.googleapis.com/v0/b/bk/o/meals%2Fowner%2Fc.jpg?alt=media&token=t" };
  db["wings/w1/meals/evil"] = { userId: "mate", imagePath: "meals/owner/a.jpg" }; // points at someone else's file
  db["wings/w1/posts/p1"] = { userId: "owner", imagePath: "posts/owner/p.jpg" };
});
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "bk";
const meal = (id: string) => ({ kind: "meal" as const, wingId: "w1", id });

describe("per-item media authorisation", () => {
  it("wing member: no meal photo without the owner's consent (default private); posts stay visible", async () => {
    delete db["users/owner/clubPrefs/main"];
    expect((await authorizeMedia("mate", meal("m1"))).ok).toBe(false);
    db["users/owner/clubPrefs/main"] = { sharing: { shareMeals: true } };
    expect((await authorizeMedia("mate", meal("m1"))).ok).toBe(false);
    expect((await authorizeMedia("owner", meal("m1"))).ok).toBe(true);
    expect((await authorizeMedia("mate", { kind: "post", wingId: "w1", id: "p1" })).ok).toBe(true);
  });
  it("owner: yes", async () => { expect(await authorizeMedia("owner", meal("m1"))).toEqual({ ok: true, path: "meals/owner/a.jpg" }); });
  it("current wing member: yes (meal and post)", async () => {
    expect((await authorizeMedia("mate", meal("m1"))).ok).toBe(true);
    expect((await authorizeMedia("mate", { kind: "post", wingId: "w1", id: "p1" })).ok).toBe(true);
  });
  it("stranger (not in wing): no", async () => { expect((await authorizeMedia("stranger", meal("m1"))).ok).toBe(false); });
  it("member who LEFT the wing: no (membership read live)", async () => {
    db["wings/w1"].memberIds = ["owner"];
    expect((await authorizeMedia("mate", meal("m1"))).ok).toBe(false);
  });
  it("private item: owner only; coach only with explicit consentPrivate; never wing-mates", async () => {
    expect((await authorizeMedia("mate", meal("m2"))).ok).toBe(false);
    expect((await authorizeMedia("owner", meal("m2"))).ok).toBe(true);
    expect((await authorizeMedia("coach", meal("m2"))).ok).toBe(false);
    db["users/owner"].coachAccess.consentPrivate = true;
    expect((await authorizeMedia("coach", meal("m2"))).ok).toBe(true);
  });
  it("coach with active coachAccess: meals yes, posts no; ex-coach no", async () => {
    expect((await authorizeMedia("coach", meal("m1"))).ok).toBe(true);
    expect((await authorizeMedia("coach", { kind: "post", wingId: "w1", id: "p1" })).ok).toBe(false);
    db["users/owner"].coachAccess.active = false;
    expect((await authorizeMedia("coach", meal("m1"))).ok).toBe(false);
  });
  it("legacy imageURL docs resolve to their path", async () => {
    expect(await authorizeMedia("mate", meal("legacy"))).toEqual({ ok: true, path: "meals/owner/c.jpg" });
  });
  it("forged doc pointing at another user's file: no", async () => {
    expect((await authorizeMedia("mate", meal("evil"))).ok).toBe(false);
    expect((await authorizeMedia("mate", meal("evil"))).ok).toBe(false);
  });
  it("missing doc / bad ids / bad kind: no", async () => {
    expect((await authorizeMedia("owner", meal("nope"))).ok).toBe(false);
    expect((await authorizeMedia("owner", { kind: "meal", wingId: "../x", id: "m1" })).ok).toBe(false);
    expect((await authorizeMedia("owner", { kind: "menu" as any, wingId: "w1", id: "m1" })).ok).toBe(false);
  });
});

describe("signed URL lifetime", () => {
  it("is 5 minutes or less", async () => {
    expect(MEDIA_URL_TTL_SECONDS).toBeLessThanOrEqual(300);
    const { expiresAt } = await signPath("meals/owner/a.jpg");
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(MEDIA_URL_TTL_SECONDS * 1000 + 50);
  });
});

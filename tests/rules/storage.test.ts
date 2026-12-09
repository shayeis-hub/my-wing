import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import { assertFails, assertSucceeds, RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc } from "firebase/firestore";
import { ref, uploadString, getBytes, list, getDownloadURL } from "firebase/storage";
import { makeEnv } from "./helpers";

let env: RulesTestEnvironment;
beforeAll(async () => { env = await makeEnv(); });
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/owner"), { wingId: "w1", wingIds: ["w1"] });
    await setDoc(doc(db, "users/mate"), { wingId: "w1", wingIds: ["w1"] });
    await setDoc(doc(db, "users/stranger"), { wingId: "w9", wingIds: ["w9"] });
    for (const p of ["meals/owner/a.jpg", "posts/owner/a.jpg", "avatars/owner/avatar.jpg"]) {
      await uploadString(ref(ctx.storage(), p), "x", "raw", { contentType: "image/jpeg" });
    }
  });
});
const st = (uid: string) => env.authenticatedContext(uid).storage();

describe("S-08 storage", () => {
  for (const p of ["meals/owner/a.jpg", "posts/owner/a.jpg"]) {
    it(`get ${p}: denied to everyone (server signs per item)`, async () => {
      for (const who of ["owner", "mate", "stranger"]) await assertFails(getBytes(ref(st(who), p)));
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), p)));
    });
    it(`metadata/downloadURL ${p}: denied (no permanent token URL can be minted)`, async () => {
      await assertFails(getDownloadURL(ref(st("mate"), p)));
      await assertFails(getDownloadURL(ref(st("owner"), p)));
    });
  }
  for (const p of ["avatars/owner/avatar.jpg"]) {
    it(`get ${p}: owner and wingmate yes, stranger no, anon no`, async () => {
      await assertSucceeds(getBytes(ref(st("owner"), p)));
      await assertSucceeds(getBytes(ref(st("mate"), p)));
      await assertFails(getBytes(ref(st("stranger"), p)));
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), p)));
    });
  }
  it("list is denied for everyone, including the owner", async () => {
    await assertFails(list(ref(st("stranger"), "meals/owner")));
    await assertFails(list(ref(st("mate"), "meals/owner")));
    await assertFails(list(ref(st("owner"), "meals/owner")));
  });
  it("uploads: image ok for own folder in meals/posts/avatars; pdf denied in posts; foreign folder denied", async () => {
    for (const p of ["meals", "posts", "avatars"]) {
      await assertSucceeds(uploadString(ref(st("owner"), `${p}/owner/new.jpg`), "x", "raw", { contentType: "image/jpeg" }));
      await assertFails(uploadString(ref(st("stranger"), `${p}/owner/new2.jpg`), "x", "raw", { contentType: "image/jpeg" }));
    }
    await assertFails(uploadString(ref(st("owner"), "posts/owner/doc.pdf"), "x", "raw", { contentType: "application/pdf" }));
  });
});

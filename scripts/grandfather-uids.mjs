// Resolves the legacy lifetime-access e-mail list to Firebase UIDs and (optionally) records them in
// config/entitlements.grandfatheredUids. Dry-run by default; production needs ALLOW_PROD_FIREBASE=1 + --apply
// and is a separately approved step. Does NOT flip legacyEmailTrust (do that by hand once all owners are listed).
//   node scripts/grandfather-uids.mjs --project <id> [--apply]
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const project = arg("--project"), apply = process.argv.includes("--apply");
if (!project) { console.error("usage: --project <id> [--apply]"); process.exit(2); }
if (project === "my-wing-46c77" && process.env.ALLOW_PROD_FIREBASE !== "1") { console.error("Refusing production without ALLOW_PROD_FIREBASE=1"); process.exit(2); }
const EMAILS = ["sivan.ati@gmail.com", "shayeis@gmail.com", "reutnatu@gmail.com"]; // = GRANDFATHERED_EMAILS in lib/subscription.ts
admin.initializeApp({ projectId: project });
const found = [];
for (const email of EMAILS) {
  try {
    const u = await admin.auth().getUserByEmail(email);
    found.push({ email, uid: u.uid, emailVerified: u.emailVerified, providers: u.providerData.map((p) => p.providerId) });
  } catch { found.push({ email, uid: null }); }
}
console.log(apply ? "APPLY" : "DRY-RUN", JSON.stringify(found, null, 2));
const ready = found.filter((f) => f.uid && (f.emailVerified || f.providers.some((p) => p !== "password"))).map((f) => f.uid);
const skipped = found.filter((f) => !f.uid || !ready.includes(f.uid));
if (skipped.length) console.log("NOT recorded (no account, or unverified password account - confirm with the person first):", skipped.map((s) => s.email));
if (apply && ready.length) {
  await admin.firestore().doc("config/entitlements").set({ grandfatheredUids: admin.firestore.FieldValue.arrayUnion(...ready) }, { merge: true });
  console.log("recorded", ready.length, "uid(s)");
}

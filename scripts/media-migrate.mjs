// Usage (dry-run by default):
//   node scripts/media-migrate.mjs backfill|rotate --project <id> [--apply]
// Production (my-wing-46c77) additionally needs ALLOW_PROD_FIREBASE=1 AND --apply is a deliberate,
// separately approved step. Order: backfill -> verify app -> rotate. Tokens cannot be restored by this script.
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const admin = require("firebase-admin");

const [cmd] = process.argv.slice(2);
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const project = arg("--project");
const apply = process.argv.includes("--apply");
if (!["backfill", "rotate"].includes(cmd) || !project) { console.error("usage: media-migrate.mjs backfill|rotate --project <id> [--apply]"); process.exit(2); }
if (project === "my-wing-46c77" && process.env.ALLOW_PROD_FIREBASE !== "1") { console.error("Refusing production without ALLOW_PROD_FIREBASE=1"); process.exit(2); }

const bucketName = arg("--bucket") ?? `${project}.firebasestorage.app`;
admin.initializeApp({ projectId: project, storageBucket: bucketName });
const { backfillImagePaths, rotateDownloadTokens } = await import("../lib/server/mediaMigration.ts").catch(() => { console.error("run with: npx tsx scripts/media-migrate.mjs ..."); process.exit(2); });
const db = admin.firestore();
const res = cmd === "backfill" ? await backfillImagePaths(db, bucketName, apply) : await rotateDownloadTokens(db, admin.storage().bucket(), apply);
console.log(apply ? "APPLIED" : "DRY-RUN", JSON.stringify(res, null, 2));

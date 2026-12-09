// Read-only full dump of Firestore to local JSON (small project: fine; large: use managed export instead).
//   node scripts/backup-firestore.mjs --project <id> --out <dir>
// Production needs ALLOW_PROD_FIREBASE=1 (a deliberate, approved run). Output contains personal data: keep it local, never commit it.
import { createRequire } from "module";
import fs from "fs";
import path from "path";
const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const project = arg("--project"), out = arg("--out");
if (!project || !out) { console.error("usage: --project <id> --out <dir>"); process.exit(2); }
if (project === "my-wing-46c77" && process.env.ALLOW_PROD_FIREBASE !== "1") { console.error("Refusing production without ALLOW_PROD_FIREBASE=1"); process.exit(2); }
admin.initializeApp({ projectId: project });
const db = admin.firestore();
fs.mkdirSync(out, { recursive: true });
const ser = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && typeof x.toDate === "function" ? { __ts: x.toDate().toISOString() } : x));
let n = 0;
async function dump(colRef, stream) {
  const snap = await colRef.get();
  for (const d of snap.docs) {
    stream.write(ser({ path: d.ref.path, data: d.data() }) + "\n"); n++;
    for (const sub of await d.ref.listCollections()) await dump(sub, stream);
  }
}
const stream = fs.createWriteStream(path.join(out, `firestore-${project}-${new Date().toISOString().slice(0, 10)}.jsonl`));
for (const c of await db.listCollections()) await dump(c, stream);
stream.end();
console.log("documents written:", n);

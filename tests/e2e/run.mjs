import {spawn, spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
const {privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'}, publicKeyEncoding: {type: 'spki', format: 'pem'}});
const sa = JSON.stringify({type: 'service_account', project_id: 'demo-wingpact-dev', private_key_id: 'x', private_key: privateKey, client_email: 'e2e@demo-wingpact-dev.iam.gserviceaccount.com', client_id: '1'});
const env = {...process.env, FIREBASE_SERVICE_ACCOUNT: sa, NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-wingpact-dev', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', GCLOUD_PROJECT: 'demo-wingpact-dev'};
const srv = spawn('npx', ['next', 'dev', '-p', '3001'], {env, shell: true, stdio: 'ignore'});
const stop = () => spawnSync('taskkill', ['/PID', String(srv.pid), '/T', '/F'], {stdio: 'ignore'});
let up = false;
for (let i = 0; i < 90 && !up; i++) { await new Promise((r) => setTimeout(r, 2000)); try { const r = await fetch('http://127.0.0.1:3001/api/v1/content'); up = r.status === 401; } catch {} }
if (!up) { console.log('API did not start'); stop(); process.exit(2); }
let t = spawnSync('node', ['tests/e2e/content-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/sessions-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/challenges-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/onboarding-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/weight-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/coaching-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/inbox-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/membership-e2e.mjs'], {env, stdio: 'inherit'});
if (t.status === 0) t = spawnSync('node', ['tests/e2e/admin-memberships-e2e.mjs'], {env, stdio: 'inherit'});
stop(); process.exit(t.status ?? 1);

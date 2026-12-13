// M4 step 2a: personal weight store (dual-write target) against the LOCAL emulators + local API. Synthetic users only.
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const admin = require('firebase-admin');
const API = process.env.API || 'http://127.0.0.1:3001';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'; process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
admin.initializeApp({projectId: 'demo-wingpact-dev'});
const db = admin.firestore();
let pass = 0; const fails = [];
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fails.push(m); console.log('FAIL', m); } };
async function user(name) {
  const email = `${name}-${crypto.randomUUID().slice(0, 6)}@example.test`;
  const r = await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({email, password: 'Syn-' + crypto.randomUUID(), returnSecureToken: true})})).json();
  await db.doc(`users/${r.localId}`).set({email, displayName: name});
  return {uid: r.localId, token: r.idToken};
}
const call = async (u, method, path, body) => { const r = await fetch(API + '/api/v1' + path, {method, headers: {...(u ? {authorization: 'Bearer ' + u.token} : {}), 'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined}); return {s: r.status, j: await r.json().catch(() => ({}))}; };

const A = await user('alice'), B = await user('bob');
const idA = `legacy_w_wing1_${A.uid}_2027-02-10`, idB = `legacy_w_wing1_${B.uid}_2027-02-10`;
await db.doc('wings/wing1').set({memberIds: [A.uid, B.uid], members: [{uid: A.uid, displayName: 'ALICE'}, {uid: B.uid, displayName: 'BOB'}]});
// legacy copy as the wing write would leave it
await db.doc(`wings/wing1/weightLogs/${A.uid}_2027-02-10`).set({userId: A.uid, userName: 'ALICE', date: '2027-02-10', weightKg: 80, createdAt: admin.firestore.FieldValue.serverTimestamp()});

const c1 = await call(A, 'PUT', `/me/weights/${idA}`, {localDate: '2027-02-10', weightKg: 80});
ok(c1.s === 201, 'personal copy created under the stable id');
const c2 = await call(A, 'PUT', `/me/weights/${idA}`, {localDate: '2027-02-10', weightKg: 80});
ok(c2.s === 200 && c2.j.createdAt === c1.j.createdAt, 'retry is idempotent');
const c3 = await call(A, 'PUT', `/me/weights/${idA}`, {localDate: '2027-02-10', weightKg: 79.4});
ok(c3.s === 200, 'a correction of the same day updates the same record');
const l = (await call(A, 'GET', '/me/weights')).j.items;
ok(l.length === 1 && l[0].id === idA && l[0].weightKg === 79.4, 'exactly one personal record, with the corrected value');
const stored = (await db.doc(`users/${A.uid}/trackWeights/${idA}`).get()).data();
ok(stored && stored.createdAt === c1.j.createdAt && !('wingId' in stored) && !('userName' in stored), 'stored record is personal data only');

ok((await call(A, 'PUT', `/me/weights/${idB}`, {localDate: '2027-02-10', weightKg: 60})).s === 400, 'cannot write under another user id');
ok((await call(B, 'PUT', `/me/weights/${idA}`, {localDate: '2027-02-10', weightKg: 1})).s === 400, 'other user cannot overwrite my record');
const b1 = await call(B, 'PUT', `/me/weights/${idB}`, {localDate: '2027-02-10', weightKg: 95});
ok(b1.s === 201 && (await call(B, 'GET', '/me/weights')).j.items.every((x) => x.weightKg === 95), 'second user has a separate record and list');
ok((await call(A, 'GET', '/me/weights')).j.items.every((x) => x.weightKg !== 95), 'first user never sees the second user weight');
ok((await call(null, 'PUT', `/me/weights/${idA}`, {localDate: '2027-02-10', weightKg: 80})).s === 401, 'anonymous refused');

// sharing consent and weight are independent
const prefs = async (u, sharing) => { const cur = (await call(u, 'GET', '/me/preferences')).j; return call(u, 'PUT', '/me/preferences', {revision: cur.revision, sharing}); };
ok((await prefs(A, {shareName: true, shareMeals: true, shareProgress: true, shareWeight: true})).s === 200, 'alice enables every sharing flag explicitly');
const feed = async () => (await call(B, 'GET', '/wings/wing1/feed'));
let f = await feed();
ok(f.s === 200 && !/79\.4|weight|kg/i.test(JSON.stringify(f.j)), 'with all sharing on, the wing feed still has no weight');
ok((await prefs(A, {shareName: false, shareMeals: false, shareProgress: false, shareWeight: false})).s === 200, 'alice revokes sharing');
f = await feed();
ok(!/79\.4|weight|ALICE/.test(JSON.stringify(f.j)), 'after revocation nothing of alice is exposed');
ok((await call(A, 'GET', '/me/weights')).j.items.some((x) => x.id === idA && x.weightKg === 79.4), 'revoking sharing does not delete the personal record');
await db.doc('wings/wing1').set({memberIds: [B.uid], members: [{uid: B.uid, displayName: 'BOB'}]});
ok((await call(A, 'GET', '/me/weights')).j.items.some((x) => x.id === idA), 'after leaving the wing the personal history is still readable');
ok((await call(A, 'GET', '/me/preferences')).j.sharing.shareName === false, 'defaults stayed share-nothing until explicit choice');

console.log(fails.length ? `${fails.length} FAILED, ${pass} passed` : `ALL ${pass} weight e2e checks passed`);
process.exit(fails.length ? 1 : 0);

// M10 step 1: membership model against the LOCAL emulators + local API. Synthetic users only.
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
async function user(name, role) {
  const email = `${name}-${crypto.randomUUID().slice(0, 6)}@example.test`;
  const r = await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({email, password: 'Synthetic-' + crypto.randomUUID(), returnSecureToken: true})})).json();
  await db.doc(`users/${r.localId}`).set(role ? {role, email, displayName: name} : {email, displayName: name});
  return {uid: r.localId, token: r.idToken};
}
const call = async (u, method, path, body) => { const r = await fetch(API + '/api/v1' + path, {method, headers: {...(u ? {authorization: 'Bearer ' + u.token} : {}), 'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}); let j = null; try { j = await r.json(); } catch {} return {s: r.status, j}; };
const DAY = 86400000, jd = (ms) => new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Jerusalem'}).format(ms);
const A = await user('admin', 'admin');
const M = await user('member'), G = await user('guest');
const iso = (ms) => new Date(ms).toISOString();
const me = async (u) => (await call(u, 'GET', '/me/membership')).j;
const evs = async (u) => (await db.collection(`users/${u.uid}/membershipEvents`).get()).docs.map((d) => ({id: d.id, ...d.data()})).sort((a, b) => a.id < b.id ? -1 : 1);
const content = async (u) => (await call(u, 'GET', '/content')).s;

ok((await call(null, 'GET', '/me/membership')).s === 401, 'no token -> 401');
ok((await me(G)).state === 'none' && (await me(G)).active === false, 'no document -> none');

// legacy shape through the existing admin route
const g = await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true, until: iso(Date.now() + 10 * 86400000)});
ok(g.s === 200, 'existing /admin/grants still works');
const d1 = (await db.doc(`users/${M.uid}/clubMembership/main`).get()).data();
ok(d1.status === 'active' && d1.source === 'manual_grant' && typeof d1.until === 'string' && d1.by && d1.updatedAt, 'legacy fields kept, source added');
ok((await me(M)).state === 'active' && (await me(M)).source === 'manual_grant', 'member sees active state');
ok((await evs(M)).length === 1 && (await evs(M))[0].type === 'granted', 'one grant event');

// a gift, then cancel and undo through the member endpoint (real transactions)
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true, source: 'gift', plan: 'yearly', until: iso(Date.now() + 20 * 86400000)})).s === 200, 'gift grant');
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true, source: 'payment', until: iso(Date.now() + 86400000)})).s === 400, 'an admin cannot forge a payment source');
const c1 = await call(M, 'PUT', '/me/membership/cancel', {requested: true});
ok(c1.s === 200 && c1.j.state === 'cancel_pending' && c1.j.active === true, 'cancel keeps access until the end');
ok((await call(M, 'PUT', '/me/membership/cancel', {requested: true})).s === 409, 'second cancel refused');
const c2 = await call(M, 'PUT', '/me/membership/cancel', {requested: false});
ok(c2.s === 200 && c2.j.state === 'active' && c2.j.cancelRequested === false, 'cancel request withdrawn');
ok((await call(G, 'PUT', '/me/membership/cancel', {requested: true})).s === 409, 'a non-member cannot cancel');
ok((await evs(G)).length === 0 && (await evs(A)).length === 0, 'no events for other users');
const ev = await evs(M);
ok(ev.map((e) => e.type).join() === 'granted,granted,cancel_requested,cancel_undone' && ev.map((e) => e.id).join() === 'e000001,e000002,e000003,e000004', 'events appended in order, none overwritten');

// revoke keeps separately bought items
await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'purchase', contentId: 'course-e2e', active: true});
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: false})).s === 200, 'revoke');
const d2 = (await db.doc(`users/${M.uid}/clubMembership/main`).get()).data();
ok(d2.status === 'revoked' && (await me(M)).active === false, 'revoked is not active');
ok((await db.doc(`users/${M.uid}/clubPurchases/course-e2e`).get()).exists, 'the purchase document is untouched');
ok((await evs(M)).length === 5 && (await evs(M))[4].type === 'revoked', 'revoke event appended');

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:', fails); process.exit(1); }
console.log('ALL ' + pass + ' membership e2e checks passed');

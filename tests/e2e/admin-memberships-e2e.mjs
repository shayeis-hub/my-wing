// M12: admin membership views against the LOCAL emulators + local API. Synthetic users only.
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

ok((await call(null, 'GET', '/admin/memberships')).s === 401, 'no token -> 401');
ok((await call(M, 'GET', '/admin/memberships')).s === 403 && (await call(M, 'GET', '/admin/memberships/' + G.uid)).s === 403, 'a member is refused');
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true, until: iso(Date.now() + 5 * 86400000)})).s === 200, 'manual grant');
ok((await call(A, 'POST', '/admin/grants', {uid: G.uid, type: 'membership', active: true, source: 'gift', plan: 'yearly', until: iso(Date.now() + 30 * 86400000)})).s === 200, 'gift grant');
ok((await call(A, 'POST', '/admin/grants', {uid: G.uid, type: 'membership', active: true, source: 'payment', until: iso(Date.now() + 86400000)})).s === 400, 'payment source refused');
await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'purchase', contentId: 'course-adm', active: true});
const l = (await call(A, 'GET', '/admin/memberships')).j;
const row = (u) => l.items.find((x) => x.uid === u.uid);
ok(row(M)?.source === 'manual_grant' && row(G)?.source === 'gift' && row(G)?.plan === 'yearly', 'list shows source and plan');
ok(l.summary.total >= 2 && l.truncated === false, 'summary and not truncated');
ok(!/displayName|email|@example/.test(JSON.stringify(l)), 'no profile data in the list');
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: false})).s === 200, 'revoke');
const d = (await call(A, 'GET', '/admin/memberships/' + M.uid)).j;
ok(d.membership.state === 'revoked' && d.events.map((e) => e.type).join() === 'revoked,granted', 'detail: state and newest-first history on real Firestore');
ok(d.purchases.ids.join() === 'course-adm', 'purchases are untouched by the revoke');
ok((await call(A, 'GET', '/admin/memberships/ghost-user')).s === 404 && (await call(A, 'GET', '/admin/memberships/a%2Fb')).s >= 400, 'unknown and malformed uid refused');

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:', fails); process.exit(1); }
console.log('ALL ' + pass + ' admin memberships e2e checks passed');

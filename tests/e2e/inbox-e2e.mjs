// M9 step 1: club inbox against the LOCAL emulators + local API. Synthetic users only.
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
const sess = (o = {}) => ({title: 'מפגש חודשי', activity: 'מפגש קהילתי', description: 'על התמדה', date: jd(Date.now() + 3 * DAY), time: '20:30', durationMin: 60, hostKind: 'מנחה', hostName: 'דנה', joinUrl: 'https://example.test/join', capacity: null, access: 'חברים', price: 0, ...o});
const A = await user('admin', 'admin');
const M = await user('member'), M2 = await user('member2'), G = await user('guest');
for (const m of [M, M2]) await call(A, 'POST', '/admin/grants', {uid: m.uid, type: 'membership', active: true});
const box = async (u) => (await call(u, 'GET', '/me/inbox')).j;

ok((await call(null, 'GET', '/me/inbox')).s === 401, 'no token -> 401');
ok((await box(G)).entitled === false, 'non-member is locked');

// session change and cancellation
const c = (await call(A, 'POST', '/admin/sessions', sess({title: 'הרצאה על שינה'}))).j;
const p = (await call(A, 'POST', `/admin/sessions/${c.id}/status`, {action: 'publish', revision: c.revision})).j;
await call(M, 'PUT', `/sessions/${c.id}/registration`, {registered: true});
const e1 = await call(A, 'PUT', `/admin/sessions/${c.id}`, {...sess({title: 'הרצאה על שינה', description: 'תיאור אחר'}), revision: p.revision});
ok(e1.s === 200 && (await box(M)).items.length === 0, 'a description edit does not notify');
const e2 = await call(A, 'PUT', `/admin/sessions/${c.id}`, {...sess({title: 'הרצאה על שינה', description: 'תיאור אחר', time: '21:15'}), revision: e1.j.revision});
const b1 = await box(M);
ok(e2.s === 200 && b1.items.length === 1 && b1.items[0].kind === 'session_changed' && b1.unread === 1, 'a time change notifies the registered member');
ok((await box(M2)).items.length === 0, 'a member who is not registered gets nothing');
ok(!JSON.stringify(b1).includes('21:15'), 'the update carries no details of the change');
const x = await call(A, 'POST', `/admin/sessions/${c.id}/status`, {action: 'cancel', revision: e2.j.revision});
const b2 = await box(M);
ok(x.s === 200 && b2.items.length === 2 && b2.items[0].kind === 'session_cancelled' && b2.items[0].sessionTitle === 'הרצאה על שינה', 'cancellation notifies once');
ok((await box(M2)).items.length === 0 && (await box(G)).items.length === 0, 'still nothing for other members');

// staff reply
await call(M, 'POST', '/me/coaching/messages', {text: 'שאלה פרטית ייחודית 98765'});
await call(M, 'POST', '/me/coaching/handoff', {action: 'request'});
await call(A, 'POST', `/admin/coaching/${M.uid}/takeover`, {});
await Promise.all([1, 2, 3].map((i) => call(A, 'POST', `/admin/coaching/${M.uid}/messages`, {text: 'תשובה סודית ' + i, clientId: 'e2e-inbox-0000' + i})));
const b3 = await box(M);
const cr = b3.items.filter((i) => i.kind === 'coach_reply');
ok(cr.length === 1 && cr[0].read === false, 'parallel staff replies create a single update');
ok(!/98765|סודית|שאלה פרטית/.test(JSON.stringify(b3)), 'no conversation text in the inbox');
ok((await box(M2)).items.length === 0, 'other member sees none of it');

// reading
const r1 = await call(M, 'POST', '/me/inbox/read', {ids: [cr[0].id]});
ok(r1.s === 200 && r1.j.unread === b3.unread - 1, 'mark one as read');
ok((await call(M2, 'POST', '/me/inbox/read', {ids: [cr[0].id]})).j.changed === 0, 'another member cannot touch it');
const r2 = await call(M, 'POST', '/me/inbox/read', {all: true});
ok(r2.j.unread === 0 && (await call(M, 'POST', '/me/inbox/read', {all: true})).j.changed === 0, 'mark all, idempotent');
await call(A, 'POST', `/admin/coaching/${M.uid}/messages`, {text: 'עוד אחת'});
ok((await box(M)).unread === 1, 'a new staff reply re-opens the update as unread');
const raw = (await db.collection(`users/${M.uid}/clubInbox`).get()).size;
ok(raw === (await box(M)).items.length, 'stored updates equal what the API returns');

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:', fails); process.exit(1); }
console.log('ALL ' + pass + ' inbox e2e checks passed');

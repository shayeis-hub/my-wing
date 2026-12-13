// M7 step 1: coaching (AI + human) against the LOCAL emulators + local API. Synthetic users only.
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

const A = await user('admin', 'admin'), A2 = await user('admin2', 'admin');
const M = await user('member'), M2 = await user('member2'), G = await user('guest');
for (const m of [M, M2]) await call(A, 'POST', '/admin/grants', {uid: m.uid, type: 'membership', active: true});
await db.doc('contentPublished/c-sleep').set({title: 'שינה טובה בערב', kind: 'מאמר', topic: 'שינה', access: 'חברים', summary: 'שגרת ערב שקטה לשינה טובה', publishedAt: new Date().toISOString()});
await db.doc(`users/${M.uid}/trackWeights/w1`).set({weightKg: 91.7, localDate: '2027-03-01'});

ok((await call(null, 'GET', '/me/coaching')).s === 401, 'no token -> 401');
ok((await call(G, 'GET', '/me/coaching')).j.entitled === false, 'non-member is locked');
ok((await call(G, 'POST', '/me/coaching/messages', {text: 'hi'})).s === 403, 'non-member cannot write');
ok((await call(M, 'GET', '/admin/coaching')).s === 403, 'member cannot use the staff list');

const s1 = await call(M, 'POST', '/me/coaching/messages', {text: 'איך משפרים שינה בערב?', clientId: 'e2e-key-000001'});
ok(s1.s === 201 && s1.j.result.aiDelivered && s1.j.messages.length === 2, 'member message saved and local AI answered once');
ok(s1.j.messages[1].sourceIds.includes('c-sleep') && !JSON.stringify(s1.j).includes('91.7'), 'answer cites published content and holds no tracking data');
const rep = await call(M, 'POST', '/me/coaching/messages', {text: 'איך משפרים שינה בערב?', clientId: 'e2e-key-000001'});
ok(rep.s === 200 && rep.j.messages.length === 2, 'retry with the same clientId adds nothing');
const re = await call(M, 'GET', '/me/coaching');
ok(re.j.messages.length === 2 && re.j.thread.mode === 'ai', 'history survives a fresh read');
ok((await call(M2, 'GET', '/me/coaching')).j.messages.length === 0, 'other member sees nothing of it');

const h = await call(M, 'POST', '/me/coaching/handoff', {action: 'request'});
ok(h.s === 200 && h.j.thread.mode === 'waiting', 'member requests a human');
const l1 = await call(A, 'GET', '/admin/coaching');
ok(l1.j.summary.waiting === 1 && l1.j.items[0].uid === M.uid && !JSON.stringify(l1.j).includes('שינה'), 'staff sees a pending request, status only');
const w = await call(M, 'POST', '/me/coaching/messages', {text: 'מישהו שם?'});
ok(w.j.result.aiSkipped === 'mode' && w.j.messages.length === 4, 'while waiting the AI stays silent');

const t1 = await call(A, 'POST', `/admin/coaching/${M.uid}/takeover`, {});
ok(t1.s === 200 && t1.j.thread.mode === 'human' && t1.j.thread.assignedToMe, 'staff takes over');
ok((await call(A2, 'POST', `/admin/coaching/${M.uid}/takeover`, {})).s === 409, 'second admin cannot take a held conversation');
ok((await call(A2, 'POST', `/admin/coaching/${M.uid}/messages`, {text: 'x'})).s === 409, 'second admin cannot reply');
const sr = await call(A, 'POST', `/admin/coaching/${M.uid}/messages`, {text: 'שלום, אני כאן', clientId: 'e2e-staff-0001'});
ok(sr.s === 201, 'staff replies');
const mv = await call(M, 'GET', '/me/coaching');
ok(mv.j.thread.mode === 'human' && mv.j.messages.at(-1).author === 'staff', 'member sees the staff reply and the human state');

// concurrent member messages while staff holds: real emulator transactions must keep a gap-free, unique seq
await Promise.all([1, 2, 3, 4, 5].map((i) => call(M, 'POST', '/me/coaching/messages', {text: 'הודעה ' + i, clientId: 'e2e-par-00000' + i})));
const par = (await call(M, 'GET', '/me/coaching')).j.messages.map((m) => m.seq);
ok(new Set(par).size === par.length && par.every((s, i) => i === 0 || s > par[i - 1]), 'parallel sends keep unique ordered seq numbers');

const rl = await call(A, 'POST', `/admin/coaching/${M.uid}/release`, {});
ok(rl.s === 200 && rl.j.thread.mode === 'ai', 'staff returns the conversation to the AI');
const after = await call(M, 'POST', '/me/coaching/messages', {text: 'שוב שאלה על שינה'});
ok(after.j.result.aiDelivered && after.j.messages.at(-1).author === 'ai', 'AI answers again after release');
ok((await call(A, 'POST', `/admin/coaching/${M.uid}/messages`, {text: 'x'})).s === 409, 'staff cannot reply after release');

const raw = (await db.collection(`users/${M.uid}/coachingMessages`).get()).size;
ok(raw === (await call(M, 'GET', '/me/coaching')).j.messages.length, 'stored messages equal what the API returns');
ok((await db.doc(`clubCoaching/${M.uid}`).get()).exists && !JSON.stringify((await db.doc(`clubCoaching/${M.uid}`).get()).data()).includes('שינה'), 'staff mirror exists and holds no message text');

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:', fails); process.exit(1); }
console.log('ALL ' + pass + ' coaching e2e checks passed');

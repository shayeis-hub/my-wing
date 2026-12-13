// Sessions module end-to-end check against the LOCAL emulators + a running local API (synthetic users only).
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
const sess = (o = {}) => ({title: 'מפגש e2e', activity: 'מפגש קהילתי', description: 'תיאור', date: jd(Date.now() + 3 * DAY), time: '20:30', durationMin: 60, hostKind: 'מנחה', hostName: 'שי', joinUrl: 'https://meet.example.com/x', capacity: null, access: 'חברים', price: 0, ...o});

const A = await user('admin', 'admin');
const members = []; for (let i = 0; i < 8; i++) members.push(await user('m' + i));
for (const m of members) await call(A, 'POST', '/admin/grants', {uid: m.uid, type: 'membership', active: true});
const nonMember = await user('nonmember');

// lifecycle
let c = (await call(A, 'POST', '/admin/sessions', sess({capacity: 3}))).j;
ok(c?.id && c.status === 'טיוטה', 'admin creates a draft session');
ok((await call(members[0], 'GET', '/sessions')).j.items.length === 0, 'draft is not on the board');
ok((await call(members[0], 'POST', '/admin/sessions', sess())).s === 403, 'member cannot create sessions');
const pub = await call(A, 'POST', `/admin/sessions/${c.id}/status`, {action: 'publish', revision: c.revision});
ok(pub.s === 200 && pub.j.status === 'פורסם', 'publish works');
ok((await call(members[0], 'GET', '/sessions')).j.items.length === 1, 'published session is on the board');
const nm = (await call(nonMember, 'GET', '/sessions')).j.items[0];
ok(nm && nm.entitled === false && nm.joinUrl === '', 'non-member sees it but is not entitled and gets no link');
ok((await call(nonMember, 'PUT', `/sessions/${c.id}/registration`, {registered: true})).s === 403, 'non-member cannot register');

// concurrency: 8 members race for 3 places, and one member fires 5 parallel duplicate requests
const race = await Promise.all(members.map((m) => call(m, 'PUT', `/sessions/${c.id}/registration`, {registered: true})));
const won = race.filter((x) => x.s === 200).length, full = race.filter((x) => x.s === 409 && x.j.code === 'session_full').length;
ok(won === 3 && full === 5, `8 parallel registrations, capacity 3 -> exactly 3 succeed (got ${won}), 5 are "full" (got ${full})`);
const detail = (await call(A, 'GET', `/admin/sessions/${c.id}`)).j;
ok(detail.registeredCount === 3 && new Set(detail.attendees.map((a) => a.uid)).size === 3, 'stored attendee list has 3 distinct members');
let d = (await call(A, 'POST', '/admin/sessions', sess({capacity: 5}))).j; await call(A, 'POST', `/admin/sessions/${d.id}/status`, {action: 'publish', revision: d.revision});
const dup = await Promise.all([0, 1, 2, 3, 4].map(() => call(members[0], 'PUT', `/sessions/${d.id}/registration`, {registered: true})));
const dd = (await call(A, 'GET', `/admin/sessions/${d.id}`)).j;
ok(dup.every((x) => x.s === 200) && dd.registeredCount === 1, '5 parallel duplicate registrations by one member -> registered once');
// winner sees link, loser does not
const winner = members[race.findIndex((x) => x.s === 200)], loser = members[race.findIndex((x) => x.s === 409)];
ok((await call(winner, 'GET', `/sessions/${c.id}`)).j.joinUrl === 'https://meet.example.com/x', 'registered member gets the join link');
ok((await call(loser, 'GET', `/sessions/${c.id}`)).j.joinUrl === '', 'unregistered member gets no link');
// free place can be taken after a cancel
await call(winner, 'PUT', `/sessions/${c.id}/registration`, {registered: false});
ok((await call(loser, 'PUT', `/sessions/${c.id}/registration`, {registered: true})).s === 200, 'a freed place can be taken');
// cancel session
const cur = (await call(A, 'GET', `/admin/sessions/${c.id}`)).j;
ok((await call(A, 'POST', `/admin/sessions/${c.id}/status`, {action: 'cancel', revision: cur.revision})).s === 200, 'admin cancels the session (registrations did not break the revision)');
const regd = [...new Set(race.map((x, i) => x.s === 200 ? i : -1).filter((i) => i >= 0))].map((i) => members[i]).filter((m) => m !== winner);
ok(regd.length > 0 && (await call(regd[0], 'GET', '/sessions')).j.items.some((x) => x.status === 'בוטל'), 'a registered member still sees the cancelled session');
ok((await call(nonMember, 'GET', '/sessions')).j.items.every((x) => x.id !== c.id), 'others do not see it');

// recording -> library
let p = (await call(A, 'POST', '/admin/sessions', sess({date: jd(Date.now() - 2 * DAY), title: 'מפגש שהסתיים'}))).j;
await call(A, 'POST', `/admin/sessions/${p.id}/status`, {action: 'publish', revision: p.revision});
ok((await call(members[1], 'PUT', `/sessions/${p.id}/registration`, {registered: true})).s === 409, 'cannot register to an ended session');
const rec = await call(A, 'POST', `/admin/sessions/${p.id}/recording`, {url: 'https://video.example.com/r1'});
ok(rec.s === 200 && rec.j.contentId, 'admin adds a recording');
const lib = await call(members[1], 'GET', '/content');
ok(lib.j.items.some((x) => x.id === rec.j.contentId && x.kind === 'הקלטה'), 'the recording appears in the normal content library for an entitled member');
ok((await call(nonMember, 'GET', '/content')).j.items.every((x) => x.id !== rec.j.contentId), 'and not for a non-member');
const board = (await call(members[1], 'GET', '/sessions')).j.items.find((x) => x.id === p.id);
ok(board && board.recording && board.recording.contentId === rec.j.contentId && board.phase === 'ended', 'the session on the board points at the recording');
ok((await db.doc(`contentPublished/${rec.j.contentId}`).get()).exists, 'recording is a published content snapshot (single content track)');

// account cleanup: removing a uid from attendee lists (the exact operation purgeUserData performs)
const q = await db.collection('clubSessions').where('attendeeIds', 'array-contains', members[0].uid).get();
await Promise.all(q.docs.map((s) => s.ref.update({attendeeIds: admin.firestore.FieldValue.arrayRemove(members[0].uid)})));
ok((await call(A, 'GET', `/admin/sessions/${d.id}`)).j.registeredCount === 0, 'array-contains + arrayRemove cleanup works on the real emulator');
console.log(`\n${pass} passed, ${fails.length} failed`); if (fails.length) { console.log(fails.join('\n')); process.exit(1); }

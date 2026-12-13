// Challenges module end-to-end check against the LOCAL emulators + a running local API (synthetic users only).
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
const ch = (o = {}) => ({title: 'אתגר e2e', description: 'תיאור', startDate: jd(Date.now() - 2 * DAY), endDate: jd(Date.now() + 5 * DAY), dailyAction: 'פעולה יומית', targetDays: 5, access: 'חברים', price: 0, ...o});

const A = await user('admin', 'admin');
const M = await user('member'), M2 = await user('member2'), G = await user('guest');
for (const m of [M, M2]) await call(A, 'POST', '/admin/grants', {uid: m.uid, type: 'membership', active: true});

let c = (await call(A, 'POST', '/admin/challenges', ch())).j;
ok(c?.id && c.status === 'טיוטה' && c.joinedCount === 0, 'admin creates a draft challenge');
ok((await call(M, 'POST', '/admin/challenges', ch())).s === 403, 'member cannot create challenges');
ok((await call(M, 'GET', '/challenges')).j.items.length === 0, 'draft is not visible to members');
const pub = await call(A, 'POST', `/admin/challenges/${c.id}/status`, {action: 'publish', revision: c.revision});
ok(pub.s === 200 && pub.j.status === 'פורסם', 'publish works');
const gv = (await call(G, 'GET', '/challenges')).j.items[0];
ok(gv && gv.entitled === false && gv.canJoin === false, 'non-member sees it, not entitled, cannot join');
ok((await call(G, 'PUT', `/challenges/${c.id}/participation`, {joined: true})).s === 403, 'non-member join is refused');

// parallel joins by one member count once
const joins = await Promise.all([0, 1, 2, 3, 4, 5].map(() => call(M, 'PUT', `/challenges/${c.id}/participation`, {joined: true})));
ok(joins.every((x) => x.s === 200), '6 parallel joins by one member all answer 200');
let adm = (await call(A, 'GET', `/admin/challenges/${c.id}`)).j;
ok(adm.joinedCount === 1, `joinedCount is 1 after 6 parallel joins (got ${adm.joinedCount})`);
// two different members in parallel
await Promise.all([M2].map((m) => call(m, 'PUT', `/challenges/${c.id}/participation`, {joined: true})));
adm = (await call(A, 'GET', `/admin/challenges/${c.id}`)).j;
ok(adm.joinedCount === 2, 'a second member joins -> 2');

// parallel check-ins for the same day record it once
const marks = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(() => call(M, 'PUT', `/challenges/${c.id}/checkins`, {done: true})));
const okc = marks.filter((x) => x.s === 200).length, dup = marks.filter((x) => x.s === 409 && x.j.code === 'already_checked_in').length;
ok(okc === 1 && dup === 7, `8 parallel check-ins for today -> exactly 1 recorded (got ${okc}), 7 refused as duplicate (got ${dup})`);
const stored = (await db.doc(`users/${M.uid}/challengeParticipation/${c.id}`).get()).data();
ok(stored.checkins.length === 1, 'stored check-ins hold today once');
const y = await call(M, 'PUT', `/challenges/${c.id}/checkins`, {done: true, date: jd(Date.now() - DAY)});
ok(y.s === 200 && y.j.progress.doneDays === 2 && y.j.progress.streak === 2, 'yesterday can be marked; progress 2 days, streak 2');
ok((await call(M, 'PUT', `/challenges/${c.id}/checkins`, {done: true, date: jd(Date.now() - 3 * DAY)})).s === 422, 'a day older than yesterday is refused');
ok((await call(M, 'PUT', `/challenges/${c.id}/checkins`, {done: true, date: jd(Date.now() + DAY)})).s === 422, 'a future day is refused');

// privacy
const mine = (await call(M2, 'GET', '/challenges')).j;
ok(mine.items[0].progress.doneDays === 0 && !JSON.stringify(mine).includes(M.uid), 'another member sees only their own zero progress, no uid of others');
ok(!/joinedCount|leaderboard|rank/i.test(JSON.stringify(mine)), 'member payload has no counts or ranking fields');
const admList = JSON.stringify((await call(A, 'GET', '/admin/challenges')).j);
ok(!admList.includes(M.uid) && !admList.includes('checkins'), 'admin list exposes neither who joined nor check-ins');

// lock after join, close, archive
const lock = await call(A, 'PUT', `/admin/challenges/${c.id}`, {...ch({dailyAction: 'שינוי'}), revision: adm.revision});
ok(lock.s === 422, 'daily action is locked once members joined');
const cl = await call(A, 'POST', `/admin/challenges/${c.id}/status`, {action: 'close', revision: adm.revision});
ok(cl.s === 200 && cl.j.status === 'סגור', 'admin closes the challenge');
ok((await call(M, 'PUT', `/challenges/${c.id}/checkins`, {done: true, date: jd(Date.now() - DAY)})).s === 409, 'closed challenge refuses new check-ins');
ok((await call(M, 'GET', `/challenges/${c.id}`)).j.progress.doneDays === 2, 'a joined member still sees own progress after close');
ok((await call(G, 'GET', `/challenges/${c.id}`)).s === 404, 'a non-joined member no longer sees a closed challenge');
const ar = await call(A, 'POST', `/admin/challenges/${c.id}/status`, {action: 'archive', revision: cl.j.revision});
ok(ar.s === 200 && ar.j.status === 'ארכיון', 'admin archives it');

// leave deletes progress and decrements the aggregate
const left = await call(M2, 'PUT', `/challenges/${c.id}/participation`, {joined: false});
ok(left.s === 200 && left.j.joined === false, 'member leaves');
ok(!(await db.doc(`users/${M2.uid}/challengeParticipation/${c.id}`).get()).exists, 'participation record is deleted on leave');
ok((await call(A, 'GET', `/admin/challenges/${c.id}`)).j.joinedCount === 1, 'aggregate decremented to 1');

console.log(fails.length ? `\n${fails.length} FAILED, ${pass} passed` : `\nALL ${pass} challenge e2e checks passed`);
process.exit(fails.length ? 1 : 0);

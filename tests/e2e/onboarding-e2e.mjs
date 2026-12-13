// Onboarding journey end-to-end check against the LOCAL emulators + a running local API (synthetic users only).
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
const M = await user('member'), M2 = await user('member2'), G = await user('guest');
for (const m of [M, M2]) await call(A, 'POST', '/admin/grants', {uid: m.uid, type: 'membership', active: true});

const g0 = await call(G, 'GET', '/me/onboarding');
ok(g0.s === 200 && g0.j.entitled === false && g0.j.status === 'locked', 'non-member: journey is locked');
ok((await call(G, 'PUT', '/me/onboarding', {step: 'basics', values: {age: 30}})).s === 403, 'non-member cannot write');
ok((await call(null, 'GET', '/me/onboarding')).s === 401, 'no token -> 401');

const s0 = await call(M, 'GET', '/me/onboarding');
ok(s0.j.entitled && s0.j.status === 'not_started' && s0.j.doneCount === 0 && s0.j.nextStep === 'basics', 'member: journey opens, not started');
const s1 = await call(M, 'PUT', '/me/onboarding', {step: 'basics', values: {age: 36, gender: 'גבר'}});
ok(s1.s === 200 && s1.j.status === 'in_progress' && s1.j.doneCount === 1 && s1.j.profile.age === 36, 'step 1 saved, progress 1/6');
await call(M, 'PUT', '/me/onboarding', {step: 'goals', values: {goal: 'לרוץ 5 ק"מ'}});
const s2 = await call(M, 'GET', '/me/onboarding');
ok(s2.j.doneCount === 2 && s2.j.profile.goal === 'לרוץ 5 ק"מ' && s2.j.nextStep === 'routine', 'progress persists across requests; next step is the first incomplete one');
ok((await call(M, 'PUT', '/me/onboarding', {step: 'basics', values: {age: 10}})).s === 400, 'invalid age rejected');
ok((await call(M, 'PUT', '/me/onboarding', {step: 'basics', values: {weight: 80}})).s === 400, 'weight (or any unknown field) is rejected');

// parallel saves of different steps by the same member both survive
const par = await Promise.all([call(M, 'PUT', '/me/onboarding', {step: 'routine', values: {routine: 'בוקר'}}), call(M, 'PUT', '/me/onboarding', {step: 'support', values: {support: 'תזכורות'}})]);
const afterPar = (await call(M, 'GET', '/me/onboarding')).j;
ok(par.every((x) => x.s === 200) && afterPar.steps.find((x) => x.id === 'routine').done && afterPar.steps.find((x) => x.id === 'support').done, 'two parallel step saves both recorded (' + afterPar.doneCount + '/6)');

// first practical step
const pub = async (body) => { const c = (await call(A, 'POST', '/admin/content', body)).j; await call(A, 'POST', `/admin/content/${c.id}/status`, {action: 'publish', revision: c.revision}); return c.id; };
const cid = await pub({title: 'מדריך תנועה', kind: 'מדריך', topic: 'תנועה', summary: 'ס', body: 'גוף', access: 'חברים', price: 0});
const sug = (await call(M, 'GET', '/me/onboarding')).j.suggestions;
ok(sug[0] && sug[0].kind === 'content' && sug[0].id === cid && sug[0].screen === 'content', 'first step is the content that matches the goal (running -> movement)');

// finish with missing steps
const fin = await call(M, 'PUT', '/me/onboarding', {complete: true});
ok(fin.s === 200 && fin.j.status === 'completed' && fin.j.doneCount < 6, 'journey can be finished with missing steps');

// privacy
const other = (await call(M2, 'GET', '/me/onboarding')).j;
ok(other.profile.age === null && !JSON.stringify(other).includes('לרוץ'), 'another member sees none of it');
const adm = (await call(A, 'GET', '/admin/onboarding')).j;
const row = adm.items.find((x) => x.uid === M.uid);
ok(row && row.status === 'completed' && !/לרוץ|"age":|"goal":|"gender":/.test(JSON.stringify(adm)), 'admin sees status and counts only, no profile values');
ok((await call(M, 'GET', '/admin/onboarding')).s === 403, 'member cannot read the admin status list');
// roster: entitled members only, including those who have not started
const roster = (await call(A, 'GET', '/admin/onboarding')).j;
const ids = roster.items.map((x) => x.uid);
ok(ids.includes(M.uid) && ids.includes(M2.uid) && !ids.includes(G.uid) && !ids.includes(A.uid), 'roster has the entitled members and not the guest');
ok(roster.summary.total === roster.items.length && roster.summary.total >= 2, 'summary total matches the roster');
await call(A, 'POST', '/admin/grants', {uid: G.uid, type: 'membership', active: true});
const r2 = (await call(A, 'GET', '/admin/onboarding')).j;
ok(r2.items.find((x) => x.uid === G.uid)?.status === 'not_started', 'a newly entitled member appears as not_started without any action of their own');
await call(A, 'POST', '/admin/grants', {uid: G.uid, type: 'membership', active: false});
ok(!(await call(A, 'GET', '/admin/onboarding')).j.items.some((x) => x.uid === G.uid), 'revoking the membership removes them from the roster');
ok(!/"age":|"goal":|"gender":|"region":|shareName|shareMeals|sharePhotos|"sharing":|wingId/i.test(JSON.stringify(r2)), 'roster has no profile, sharing or wing data');
const mirror = (await db.doc(`clubOnboarding/${M.uid}`).get()).data();
ok(!JSON.stringify(mirror).includes('לרוץ') && !('values' in mirror), 'status mirror holds no profile values');

// sharing via PUT /me/preferences: default share-nothing, explicit save, isolation between members
const p0 = (await call(M2, 'GET', '/me/preferences')).j;
ok(Object.values(p0.sharing).every((v) => v === false) && p0.revision === 0, 'preferences default to share nothing');
await call(M2, 'PUT', '/me/onboarding', {step: 'sharing', values: {}});
ok((await call(M2, 'GET', '/me/preferences')).j.revision === 0, 'finishing the sharing step alone changes no preference');
const p1 = await call(M2, 'PUT', '/me/preferences', {revision: 0, sharing: {shareProgress: true}});
ok(p1.s === 200 && p1.j.sharing.shareProgress === true && p1.j.revision === 1, 'explicit PUT updates sharing');
ok((await call(M, 'GET', '/me/preferences')).j.sharing.shareProgress === false, 'another member keeps the default');
ok((await call(M, 'PUT', '/me/preferences', {revision: 0, uid: M2.uid, sharing: {shareName: true}})).s !== 0 && (await call(M2, 'GET', '/me/preferences')).j.sharing.shareName === false, 'a member cannot write into another member preferences');
ok((await call(M2, 'PUT', '/me/preferences', {revision: 0, sharing: {shareName: true}})).s === 409, 'stale revision is refused');
ok((await call(null, 'PUT', '/me/preferences', {revision: 1, sharing: {shareName: true}})).s === 401, 'anonymous PUT is refused');
// independence from tracking data
ok(!(await db.collection(`users/${M.uid}/weights`).limit(1).get()).size, 'no tracking documents were created or needed');
console.log(fails.length ? `\n${fails.length} FAILED, ${pass} passed` : `\nALL ${pass} onboarding e2e checks passed`);
process.exit(fails.length ? 1 : 0);

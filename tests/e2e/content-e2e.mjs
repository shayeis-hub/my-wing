// End-to-end content module check against the LOCAL emulators + a running local API (synthetic users only).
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
  await db.doc(`users/${r.localId}`).set(role ? {role, email} : {email});
  return {uid: r.localId, token: r.idToken};
}
const call = async (u, method, path, body) => { const r = await fetch(API + '/api/v1' + path, {method, headers: {...(u ? {authorization: 'Bearer ' + u.token} : {}), 'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}); let j = null; try { j = await r.json(); } catch {} return {s: r.status, j}; };
const lesson = (id, o = {}) => ({id, title: 'שיעור ' + id, summary: 'ת', body: '## כותרת\n\nתוכן **מודגש**', mediaKind: 'video', mediaUrl: 'https://example.com/v', minutes: 6, ...o});
const art = (o = {}) => ({title: 'מאמר e2e', kind: 'מאמר', topic: 'שינה', access: 'חברים', price: 0, summary: 'תקציר', body: 'גוף', source: '', lessonItems: [], ...o});

const A = await user('admin', 'admin'), M = await user('member'), N = await user('nonmember'), P = await user('purchaser');

// admin-only
ok((await call(M, 'GET', '/admin/content')).s === 403, 'member cannot list admin content (403)');
ok((await call(null, 'GET', '/admin/content')).s === 401, 'no token -> 401');
ok((await call(M, 'POST', '/admin/content', art())).s === 403, 'member cannot create content (403)');

// create course, drafts invisible
let c = (await call(A, 'POST', '/admin/content', art({kind: 'קורס', title: 'קורס e2e', body: '', lessonItems: [lesson('l1'), lesson('l2'), lesson('l3')]}))).j;
ok(c?.id && c.status === 'טיוטה', 'admin creates a draft course');
ok((await call(M, 'GET', '/content/' + c.id)).s === 404, 'draft is not readable by members (404)');
ok((await call(M, 'GET', '/content')).j.items.length === 0, 'draft not listed for members');
ok((await call(A, 'POST', `/admin/content/${c.id}/status`, {action: 'publish', revision: 99})).s === 409, 'publish with stale revision -> 409');
let pub = (await call(A, 'POST', `/admin/content/${c.id}/status`, {action: 'publish', revision: c.revision}));
ok(pub.s === 200 && pub.j.status === 'פורסם', 'publish works');

// entitlements: members-only needs membership
ok((await call(M, 'GET', '/content/' + c.id)).s === 404, 'published members-only course hidden without membership');
ok((await call(M, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true})).s === 403, 'member cannot grant themselves membership (403)');
ok((await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: true})).s === 200, 'admin grants membership (emulator = allowed)');
const got = await call(M, 'GET', '/content/' + c.id);
ok(got.s === 200 && got.j.lessonItems.length === 3 && got.j.lessonItems[0].mediaUrl, 'entitled member reads the full course');
ok((await call(N, 'GET', '/content/' + c.id)).s === 404, 'non-member still gets 404');

// edit stays pending, republish
let e = await call(A, 'PUT', '/admin/content/' + c.id, {...art({kind: 'קורס', title: 'קורס e2e (עודכן)', body: '', lessonItems: [lesson('l1'), lesson('l3'), lesson('l2'), lesson('l4')]}), revision: pub.j.revision});
ok(e.s === 200 && e.j.pendingChanges === true, 'edit/reorder/add saved as pending changes');
ok((await call(M, 'GET', '/content/' + c.id)).j.title === 'קורס e2e', 'members still see the published version');
let rp = await call(A, 'POST', `/admin/content/${c.id}/status`, {action: 'publish', revision: e.j.revision});
const after = await call(M, 'GET', '/content/' + c.id);
ok(rp.s === 200 && after.j.title === 'קורס e2e (עודכן)' && after.j.lessonItems.map((l) => l.id).join() === 'l1,l3,l2,l4', 'republish updates what members see (4 lessons, new order)');

// progress, two devices
const dev1 = {...M}, dev2 = {...M};
let p1 = await call(dev1, 'PUT', `/me/course-progress/${c.id}`, {completed: ['l1'], lastLessonId: 'l1', revision: 0});
ok(p1.s === 200 && p1.j.revision === 1, 'device 1 saves progress');
let p2 = await call(dev2, 'GET', `/me/course-progress/${c.id}`);
ok(p2.j.completed.join() === 'l1', 'device 2 sees device 1 progress');
let stale = await call(dev2, 'PUT', `/me/course-progress/${c.id}`, {completed: ['l1', 'l3'], revision: 1});
ok(stale.s === 200, 'device 2 saves on top');
let conflict = await call(dev1, 'PUT', `/me/course-progress/${c.id}`, {completed: ['l1', 'l2'], revision: 1});
ok(conflict.s === 409 && conflict.j.current.completed.join() === 'l1,l3', 'device 1 stale write -> 409 with current state');
let merged = await call(dev1, 'PUT', `/me/course-progress/${c.id}`, {completed: [...conflict.j.current.completed, 'l2', 'ghost'], revision: conflict.j.current.revision});
ok(merged.s === 200 && merged.j.completed.join() === 'l1,l3,l2', 'merge retry succeeds, unknown lesson id dropped');
ok((await call(N, 'GET', `/me/course-progress/${c.id}`)).j.completed.length === 0, 'another user has no progress');
ok((await call(N, 'PUT', `/me/course-progress/${c.id}`, {completed: ['l1'], revision: 0})).s === 404, 'non-entitled user cannot write progress');

// paid separately (simulated purchase)
let paid = (await call(A, 'POST', '/admin/content', art({kind: 'מדריך', title: 'מדריך בתשלום', access: 'רכישה נפרדת', price: 49, body: 'תוכן בתשלום'}))).j;
await call(A, 'POST', `/admin/content/${paid.id}/status`, {action: 'publish', revision: paid.revision});
ok((await call(M, 'GET', '/content/' + paid.id)).s === 404, 'paid item hidden from a member without purchase');
ok((await call(A, 'POST', '/admin/grants', {uid: P.uid, type: 'purchase', contentId: paid.id, active: true})).s === 200, 'admin records a simulated purchase');
ok((await call(P, 'GET', '/content/' + paid.id)).s === 200, 'purchaser reads the paid item');
ok((await call(M, 'GET', '/content/' + paid.id)).s === 404, 'membership alone does not unlock paid item');
await call(A, 'POST', '/admin/grants', {uid: P.uid, type: 'purchase', contentId: paid.id, active: false});
ok((await call(P, 'GET', '/content/' + paid.id)).s === 404, 'revoking the purchase takes effect immediately');

// archive + revocation
const arch = await call(A, 'POST', `/admin/content/${c.id}/status`, {action: 'archive', revision: rp.j.revision});
ok(arch.s === 200 && (await call(M, 'GET', '/content/' + c.id)).s === 404, 'archive removes it from members');
await call(A, 'POST', '/admin/grants', {uid: M.uid, type: 'membership', active: false});
const free = (await call(A, 'POST', '/admin/content', art({access: 'חינם', title: 'חינם'}))).j;
await call(A, 'POST', `/admin/content/${free.id}/status`, {action: 'publish', revision: free.revision});
ok((await call(M, 'GET', '/content/' + free.id)).s === 200, 'free content readable by any signed-in user');
ok((await call(null, 'GET', '/content/' + free.id)).s === 401, 'free content still needs sign-in');

// storage really holds it server side
ok((await db.doc(`contentPublished/${free.id}`).get()).exists && (await db.doc(`contentItems/${free.id}`).get()).exists, 'draft copy and published snapshot are separate documents');
ok((await db.doc(`users/${M.uid}/courseProgress/${c.id}`).get()).exists, 'progress stored under users/{uid}/courseProgress');
console.log(`\n${pass} passed, ${fails.length} failed`); if (fails.length) { console.log(fails.join('\n')); process.exit(1); }

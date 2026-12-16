import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, initializeAuth, inMemoryPersistence, signInWithCustomToken } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, onSnapshot } from 'firebase/firestore';

const base = process.env.TEST_BASE_URL;
const password = process.env.TEST_ADMIN_PASSWORD;
assert(base && password, 'Set TEST_BASE_URL and TEST_ADMIN_PASSWORD for an empty Firebase emulator.');
const request = (path, { cookie, body, origin = base } = {}) =>
  fetch(base + '/admin/api/' + path, {
    headers: { ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }) },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });

assert.equal((await fetch(base + '/admin/')).status, 200);
assert.equal((await request('people')).status, 401);
assert.equal((await request('csv')).status, 401);
assert.equal((await request('create', { body: {} })).status, 401);
assert.equal((await request('login', { body: { password: 'incorrect' } })).status, 401);
async function login() {
  const result = await request('login', { body: { password } });
  assert.equal(result.status, 200);
  const header = result.headers.get('set-cookie');
  assert.match(header, /HttpOnly; SameSite=Strict/);
  return header.split(';')[0];
}
const a = await login();
const b = await login();
assert.equal((await request('create', { cookie: a, body: {}, origin: 'https://example.invalid' })).status, 403);

const { token, project } = await (await request('sync', { cookie: b })).json();
const app = initializeApp({ projectId: project, apiKey: 'demo-key' });
const auth = initializeAuth(app, { persistence: inMemoryPersistence });
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const store = getFirestore(app);
connectFirestoreEmulator(store, '127.0.0.1', 8080);
const signal = doc(store, 'reunionSync', 'revision');
await assert.rejects(getDocFromServer(signal), { code: 'permission-denied' });
await signInWithCustomToken(auth, token);
await assert.rejects(getDocFromServer(doc(store, 'reunionSettings', 'setup')), { code: 'permission-denied' });

let resolveReady;
let resolveNotification;
let rejectReady;
let rejectNotification;
const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
const notification = new Promise((resolve, reject) => { resolveNotification = resolve; rejectNotification = reject; });
notification.catch(() => {});
const timeout = setTimeout(() => {
  const error = new Error('Firestore did not deliver a server snapshot');
  rejectReady(error);
  rejectNotification(error);
}, 15000);
const unsubscribe = onSnapshot(signal, { includeMetadataChanges: true }, snapshot => {
  if (snapshot.metadata.fromCache) return;
  resolveReady();
  if (snapshot.exists()) resolveNotification(snapshot.data().number);
}, error => { rejectReady(error); rejectNotification(error); });
try {
  await ready;
  const sample = { name: '架空 一郎', first: 'yes', second: 'yes', comment: '=1+1' };
  const absent = { name: '架空 二郎', first: 'no', second: 'pending' };
  assert.equal((await request('import', { cookie: a, body: { people: [sample, absent] } })).status, 200);
  assert.equal(await notification, 1);
  assert.equal((await request('import', { cookie: a, body: { people: [sample] } })).status, 409);
  assert.equal((await request('create', { cookie: b, body: { ...sample, name: '架空　一郎' } })).status, 409);
  const list = async () => (await (await request('people', { cookie: b })).json()).people;
  const findPerson = async name => (await list()).find(entry => entry.name === name);
  const person = await findPerson(sample.name);
  const other = await findPerson(absent.name);
  await assert.rejects(getDocFromServer(doc(store, 'reunionPeople', person.id)), { code: 'permission-denied' });
  const update = (cookie, person, action, extra) => request('update', {
    cookie, body: { id: person.id, version: person.version, action, ...extra },
  });
  assert.equal((await update(a, other, 'collect', { event: 'first' })).status, 400);
  const concurrent = await Promise.all([
    update(a, person, 'collect', { event: 'both' }),
    update(b, person, 'collect', { event: 'both' }),
  ]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  let paid = await findPerson(sample.name);
  assert.match(paid.firstPaid, /^\d{4}-/);
  assert.equal(paid.firstPaid, paid.secondPaid);
  assert.equal((await update(b, paid, 'attendance', { event: 'first', value: 'no' })).status, 409);
  assert.equal((await update(b, paid, 'undo', { event: 'first' })).status, 400);
  assert.equal((await update(b, paid, 'undo', { event: 'first', confirmed: true })).status, 200);
  paid = await findPerson(sample.name);
  assert.equal(paid.firstPaid, null);
  assert.ok(paid.secondPaid);
  assert.equal((await update(b, paid, 'memo', { value: '立替済み' })).status, 200);
  const saved = await findPerson(sample.name);
  assert.equal(saved.memo, '立替済み');
  assert.equal(saved.comment, '=1+1');
  const csv = await (await request('csv', { cookie: a })).text();
  assert.ok(csv.includes('"\x27=1+1"') && csv.includes('立替済み'));
  const history = await (await request('history/' + person.id, { cookie: a })).json();
  assert.deepEqual(history.map(record => record.action), ['memo', 'undo', 'collect', 'import']);
  const report = { name:sample.name, payer:'カクウ イチロウ', date:'2026-01-01', amount:9000 };
  const pending = async () => (await (await request('people', {cookie:b})).json()).transfers;
  assert.equal((await request('transfer-report', {body:report,origin:'https://example.invalid'})).status,403);
  assert.equal((await request('transfer-report', {body:{...report,amount:500}})).status,400);
  const submissions = await Promise.all([1,2].map(() => request('transfer-report', {body:report})));
  for (const response of submissions) {
    assert.equal(response.status,202);
    assert.deepEqual(await response.json(),{accepted:true});
  }
  const reports = await pending();
  assert.equal(reports.length,1);
  assert.equal((await findPerson(sample.name)).firstPaid,null);
  await assert.rejects(getDocFromServer(doc(store,'reunionTransfers',reports[0].id)),{code:'permission-denied'});
  const body = {reportId:reports[0].id,decision:'confirm',confirmed:true,id:saved.id,version:saved.version};
  assert.equal((await request('review-transfer',{body})).status,401);
  assert.equal((await request('review-transfer',{body:{...body,id:other.id,version:other.version},cookie:a})).status,409);
  const reviews = await Promise.all([a,b].map(cookie => request('review-transfer',{body,cookie})));
  assert.deepEqual(reviews.map(r=>r.status).sort(),[200,409]);
  assert.equal((await pending()).length,0);
  const confirmed = await findPerson(sample.name);
  assert.ok(confirmed.firstPaid);
  assert.equal(confirmed.secondPaid,saved.secondPaid);
  assert.equal((await request('transfer-report',{body:report})).status,202);
  assert.equal((await pending()).length,0);
  await request('transfer-report',{body:{...report,amount:6000}});
  const [extra] = await pending();
  assert.equal((await request('review-transfer',{cookie:a,body:{...body,reportId:extra.id,decision:'dismiss'}})).status,200);
  assert.equal((await pending()).length,0);
  assert.deepEqual(await findPerson(sample.name),confirmed);
  console.log('振込報告・二重送信・確認権限・競合・除外 OK');
  assert.equal((await request('logout', { cookie: a, body: {} })).status, 200);
  assert.equal((await request('people', { cookie: a })).status, 401);
  console.log('認証・初期登録・同期・競合・集金・取消・メモ・CSV・履歴 OK');
} finally {
  clearTimeout(timeout);
  unsubscribe();
  await deleteApp(app);
}

import assert from 'node:assert/strict';
import WebSocket from 'ws';

const base = process.env.TEST_BASE_URL;
const password = process.env.TEST_ADMIN_PASSWORD;
assert(base && password, 'Set TEST_BASE_URL and TEST_ADMIN_PASSWORD for an empty local Worker.');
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

const live = new WebSocket(base.replace(/^http/, 'ws') + '/admin/api/live', {
  headers: { Cookie: b, Origin: base },
});
try {
  await new Promise((resolve, reject) => { live.once('open', resolve); live.once('error', reject); });
  const notification = new Promise(resolve => live.once('message', data => resolve(data.toString())));
  const sample = { name: '架空 一郎', first: 'yes', second: 'yes', comment: '=1+1' };
  const absent = { name: '架空 二郎', first: 'no', second: 'pending' };
  assert.equal((await request('import', { cookie: a, body: { people: [sample, absent] } })).status, 200);
  assert.equal(await notification, 'change');
  assert.equal((await request('import', { cookie: a, body: { people: [sample] } })).status, 409);
  assert.equal((await request('create', { cookie: b, body: { ...sample, name: '架空　一郎' } })).status, 409);
  const list = async () => (await (await request('people', { cookie: b })).json()).people;
  const [person, other] = await list();
  const update = (cookie, person, action, extra) => request('update', {
    cookie, body: { id: person.id, version: person.version, action, ...extra },
  });
  assert.equal((await update(a, other, 'collect', { event: 'first' })).status, 400);
  const concurrent = await Promise.all([
    update(a, person, 'collect', { event: 'both' }),
    update(b, person, 'collect', { event: 'both' }),
  ]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  let [paid] = await list();
  assert.match(paid.firstPaid, /^\d{4}-/);
  assert.equal(paid.firstPaid, paid.secondPaid);
  assert.equal((await update(b, paid, 'attendance', { event: 'first', value: 'no' })).status, 409);
  assert.equal((await update(b, paid, 'undo', { event: 'first' })).status, 400);
  assert.equal((await update(b, paid, 'undo', { event: 'first', confirmed: true })).status, 200);
  [paid] = await list();
  assert.equal(paid.firstPaid, null);
  assert.ok(paid.secondPaid);
  assert.equal((await update(b, paid, 'memo', { value: '立替済み' })).status, 200);
  const [saved] = await list();
  assert.equal(saved.memo, '立替済み');
  assert.equal(saved.comment, '=1+1');
  const csv = await (await request('csv', { cookie: a })).text();
  assert.ok(csv.includes('"\x27=1+1"') && csv.includes('立替済み'));
  const history = await (await request('history/' + person.id, { cookie: a })).json();
  assert.deepEqual(history.map(record => record.action), ['memo', 'undo', 'collect', 'import']);
  assert.equal((await request('logout', { cookie: a, body: {} })).status, 200);
  assert.equal((await request('people', { cookie: a })).status, 401);
  console.log('認証・初期登録・同期・競合・集金・取消・メモ・CSV・履歴 OK');
} finally {
  live.close();
}

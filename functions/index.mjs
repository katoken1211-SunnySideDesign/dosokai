import { validateTransfer, transferEvents, canConfirm } from './transfers.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { events, normalize, statuses } from './model.mjs';
import { publicFeed } from './public-feeds.mjs';

initializeApp();
const db = getFirestore();
const sessions = db.collection('reunionSessions');
const people = db.collection('reunionPeople');
const settings = db.collection('reunionSettings');
const revision = db.doc('reunionSync/revision');
const setup = settings.doc('setup');
const failures = settings.doc('loginFailures');
const password = defineSecret('ADMIN_PASSWORD');
const sessionAge = 8 * 60 * 60;
const hex = /^[a-f\d]{64}$/;
const project = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
const emulator = process.env.FUNCTIONS_EMULATOR === 'true';
const hash = value => createHash('sha256').update(value).digest();
const personRef = name => people.doc(hash(normalize(name)).toString('hex'));

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
function fail(message, status = 400) {
  throw new ApiError(message, status);
}
function field(value, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !normalize(value))) {
    fail('入力内容を確認してください。');
  }
  return value.trim();
}
function status(value) {
  if (!Object.hasOwn(statuses, value)) fail('出欠を選択してください。');
  return value;
}
function newPerson(data) {
  return {
    name: field(data.name, 150, true), className: field(data.className ?? '', 100),
    club: field(data.club ?? '', 150), comment: field(data.comment ?? '', 12000),
    first: status(data.first), second: status(data.second),
    firstPaid: null, secondPaid: null, memo: '', version: 1,
  };
}

function input(req) {
  if (!req.is('application/json')) fail('JSON が必要です。', 415);
  if (req.rawBody.length > 2_000_000) fail('入力サイズが上限を超えました。', 413);
  const data = req.body;
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('入力形式を確認してください。');
  return data;
}

function sessionCookie(token = '', age = 0) {
  const secure = emulator ? '' : '; Secure';
  return `__session=${token}; Max-Age=${age}; Path=/admin/; HttpOnly; SameSite=Strict${secure}`;
}
function sessionRef(req) {
  const token = req.get('cookie')?.match(/(?:^|;\s*)__session=([a-f\d]{64})(?:;|$)/)?.[1];
  if (!token) fail('ログインしてください。', 401);
  return sessions.doc(hash(token).toString('hex'));
}
function requireSession(snapshot) {
  const expiresAt = snapshot.data()?.expiresAt.toMillis();
  if (!expiresAt || expiresAt <= Date.now()) fail('ログインしてください。', 401);
}
function allowedOrigin(origin) {
  if (emulator) return ['http://127.0.0.1:5180', 'http://localhost:5180'].includes(origin);
  return [`https://${project}.web.app`, `https://${project}.firebaseapp.com`, process.env.ADMIN_ORIGIN]
    .some(value => value && value === origin);
}

const reports = db.collection('reunionTransfers');

async function submitReport(req) {
  if (req.rawBody.length > 2048) fail('入力内容を確認してください。', 413);
  const report = validateTransfer(input(req));
  if (!report) fail('氏名、振込名義、振込日、金額を確認してください。');
  const id = hash(JSON.stringify([normalize(report.name), normalize(report.payer), report.date, report.amount])).toString('hex');
  const ref = reports.doc(id);
  const limit = settings.doc('transferRate');
  await db.runTransaction(async tx => {
    const [previous, counter] = await tx.getAll(ref, limit);
    const now = Date.now();
    // A single bounded, rolling window for this small event. Never store raw IPs.
    const recent = (counter.data()?.recent ?? []).filter(t => t.at > now - 60000);
    const source = hash(req.ip || 'unknown').toString('hex');
    if (recent.length >= 60 || recent.filter(t => t.source === source).length >= 10) {
      fail('送信が集中しています。1分後にお試しください。', 429);
    }
    tx.set(limit, { recent: [...recent, { at: now, source }] });
    if (previous.exists) return;
    tx.create(ref, { ...report, state: 'pending', created: new Date(now).toISOString() });
    tx.set(revision, { number: FieldValue.increment(1) }, { merge: true });
  });
}

async function reviewReport(session, data) {
  if (typeof data.reportId !== 'string' || !hex.test(data.reportId) ||
      !['confirm','dismiss'].includes(data.decision) || data.confirmed !== true) fail('確認が必要です。');
  const ref = reports.doc(data.reportId);
  return db.runTransaction(async tx => {
    requireSession(await tx.get(session));
    const report = (await tx.get(ref)).data();
    if (report?.state !== 'pending') fail('処理済みです。最新の一覧をご確認ください。', 409);
    const at = new Date().toISOString();
    if (data.decision === 'confirm') {
      if (typeof data.id !== 'string' || !hex.test(data.id)) fail('名簿から参加者を選択してください。');
      const target = people.doc(data.id);
      const before = (await tx.get(target)).data();
      if (!before || before.version !== data.version || !canConfirm(before, report.amount)) {
        fail('出欠・金額・集金状況が一致しません。名簿を確認してください。', 409);
      }
      const after = { ...before, version: before.version + 1 };
      for (const { key } of transferEvents(report.amount)) {
        after[key + 'Paid'] = at;
        after[key + 'Transfer'] = ref.id;
      }
      tx.set(target, after);
      record(tx, target, at, 'transfer', before, after);
      tx.update(ref, { state: 'confirmed', personId: target.id, reviewed: at });
    } else {
      tx.update(ref, { state: 'dismissed', reviewed: at });
    }
    tx.set(revision, { number: FieldValue.increment(1) }, { merge: true });
    return {};
  });
}

async function login(req, res) {
  const expected = password.value();
  if (!expected) fail('管理ページの認証が未設定です。', 503);
  const actual = field(input(req).password, 256, true);
  const match = timingSafeEqual(hash(actual), hash(expected));
  const token = randomBytes(32).toString('hex');
  const session = sessions.doc(hash(token).toString('hex'));
  const ok = await db.runTransaction(async tx => {
    const now = Date.now();
    const recent = ((await tx.get(failures)).data()?.recent ?? []).filter(at => at > now - 15 * 60_000);
    if (recent.length >= 12) fail('試行回数の上限です。15分後に再試行してください。', 429);
    if (!match) {
      tx.set(failures, { recent: [...recent, now] });
      return false;
    }
    tx.create(session, { expiresAt: Timestamp.fromMillis(now + sessionAge * 1000) });
    return true;
  });
  if (!ok) fail('パスワードが違います。', 401);
  res.set('Set-Cookie', sessionCookie(token, sessionAge)).json({});
}

function record(tx, ref, at, action, before, after) {
  tx.create(ref.collection('history').doc(String(after.version)), { at, action, before, after, version: after.version });
}

function applyChange(before, data, at) {
  const after = { ...before };
  switch (data.action) {
    case 'attendance': {
      if (!events.some(({ key }) => key === data.event)) fail('対象の会を選択してください。');
      const next = status(data.value);
      if (next !== 'yes' && before[data.event + 'Paid']) fail('先に集金記録を取り消してください。', 409);
      after[data.event] = next;
      break;
    }
    case 'collect': {
      const keys = data.event === 'both' ? events.map(({ key }) => key) : [data.event];
      if (keys.some(key => !events.some(event => event.key === key) || before[key] !== 'yes')) {
        fail('参加予定の会のみ集金できます。');
      }
      for (const key of keys) after[key + 'Paid'] ??= at;
      break;
    }
    case 'undo':
      if (!events.some(({ key }) => key === data.event) || data.confirmed !== true) fail('取消の確認が必要です。');
      after[data.event + 'Paid'] = null;
      delete after[data.event + 'Transfer'];
      break;
    case 'memo':
      after.memo = field(data.value, 2000);
      break;
    default:
      fail('操作を選択してください。');
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  after.version++;
  return after;
}

async function mutate(route, session, data) {
  const at = new Date().toISOString();
  return db.runTransaction(async tx => {
    requireSession(await tx.get(session));

    if (route === 'update') {
      if (typeof data.id !== 'string' || !hex.test(data.id)) fail('参加者を選択してください。');
      const ref = people.doc(data.id);
      const before = (await tx.get(ref)).data();
      if (!before) fail('該当者が見つかりません。', 404);
      if (data.version !== before.version) fail('他の端末で更新されました。最新の内容を確認してもう一度操作してください。', 409);
      const after = applyChange(before, data, at);
      if (after) {
        tx.set(ref, after);
        record(tx, ref, at, data.action, before, after);
        tx.set(revision, { number: FieldValue.increment(1) }, { merge: true });
      }
      return { id: ref.id };
    }

    let entries = [data];
    if (route === 'import') {
      if ((await tx.get(setup)).exists) fail('初期名簿は登録済みです。', 409);
      if (!Array.isArray(data.people) || !data.people.length || data.people.length > 200) fail('初期名簿の形式を確認してください。');
      entries = data.people;
    }
    const roster = entries.map(entry => newPerson(entry ?? {}));
    const refs = roster.map(entry => personRef(entry.name));
    if (new Set(refs.map(ref => ref.id)).size !== refs.length ||
        (await tx.getAll(...refs)).some(doc => doc.exists)) fail('同じ氏名が登録済みです。', 409);
    for (const [index, person] of roster.entries()) {
      const ref = refs[index];
      tx.create(ref, person);
      record(tx, ref, at, route, null, person);
    }
    if (route === 'import') tx.create(setup, { at });
    tx.set(revision, { number: FieldValue.increment(1) }, { merge: true });
    return route === 'import' ? { count: refs.length } : { id: refs[0].id };
  });
}

async function listPeople() {
  return (await people.get()).docs.map(doc => ({ id: doc.id, ...doc.data() }));
}
const csvCell = value => {
  const str = String(value ?? '');
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(str) ? "'" + str : str;
  return '"' + safe.replaceAll('"', '""') + '"';
};
async function exportCsv(res) {
  const jst = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium' });
  const rows = (await listPeople()).map(person => [
    person.name, person.className, person.club, statuses[person.first], statuses[person.second],
    person.firstPaid ? jst.format(new Date(person.firstPaid)) : '',
    person.secondPaid ? jst.format(new Date(person.secondPaid)) : '', person.comment, person.memo,
  ]);
  rows.unshift(['氏名', 'クラス', '部活', '一次会', '二次会', '一次会集金日時（日本時間）', '二次会集金日時（日本時間）', '回答コメント', '集金メモ']);
  res.set('Content-Type', 'text/csv; charset=utf-8')
    .set('Content-Disposition', 'attachment; filename="reunion-collections.csv"')
    .send('\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
}

export const reunion = onRequest({
  region: 'asia-northeast1', maxInstances: 3, minInstances: 0, memory: '256MiB', secrets: [password],
}, async (req, res) => {
  const path = req.path.replace(/\/$/, '');
  if (req.method === 'GET' && ['/public-attendees.csv', '/public-quiz.csv'].includes(path)) {
    const result = await publicFeed(path, process.env);
    result.headers.forEach((value, key) => res.set(key, value));
    res.status(result.status).send(await result.text());
    return;
  }

  res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff');
  try {
    if (!path.startsWith('/admin/api/')) fail('ページが見つかりません。', 404);
    const route = path.slice('/admin/api/'.length);
    if (req.method === 'POST') {
      if (!allowedOrigin(req.get('origin'))) fail('同じサイトから操作してください。', 403);
      if (route === 'transfer-report') {
        await submitReport(req);
        return res.status(202).json({ accepted: true });
      }
      if (route === 'login') return await login(req, res);
    }
    const session = sessionRef(req);
    if (req.method === 'POST' && route === 'review-transfer') {
      return res.json(await reviewReport(session, input(req)));
    }
    if (req.method === 'POST' && ['import', 'create', 'update'].includes(route)) {
      return res.json(await mutate(route, session, input(req)));
    }
    requireSession(await session.get());

    if (req.method === 'GET') {
      if (route === 'people') {
        const [roster, initialized, pending] = await Promise.all([
          listPeople(), setup.get(), reports.where('state', '==', 'pending').get(),
        ]);
        const transfers = pending.docs.map(doc => ({ id: doc.id, ...doc.data() }))
          .sort((a,b) => a.created.localeCompare(b.created));
        return res.json({ people: roster, transfers, initialized: initialized.exists });
      }
      if (route === 'sync') {
        const token = await getAuth().createCustomToken(session.id, { reunion: true });
        return res.json({ token, project, emulator });
      }
      if (route === 'csv') return await exportCsv(res);
      const id = route.match(/^history\/([a-f\d]{64})$/)?.[1];
      if (id) {
        const history = await people.doc(id).collection('history').orderBy('version', 'desc').get();
        return res.json(history.docs.map(doc => {
          const { at, action, before, after } = doc.data();
          return { at, action, before_data: before && JSON.stringify(before), after_data: JSON.stringify(after) };
        }));
      }
    }
    if (req.method === 'POST' && route === 'logout') {
      await session.delete();
      return res.set('Set-Cookie', sessionCookie()).json({});
    }
    fail('ページが見つかりません。', 404);
  } catch (error) {
    if (error instanceof ApiError) return res.status(error.status).json({ error: error.message });
    console.error('Organizer request failed', error.code ?? error.name);
    return res.status(500).json({ error: 'サーバーで処理できませんでした。' });
  }
});

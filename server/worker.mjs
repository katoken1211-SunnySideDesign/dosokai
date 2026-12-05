import { DurableObject } from 'cloudflare:workers';
import { publicFeed } from './public-feeds.mjs';
import { events, normalize, statuses } from '../admin/model.js';

const api = '/admin/api/';
const sessionAge = 8 * 60 * 60;
const secureHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { ...secureHeaders, ...headers } });
const fail = (message, status = 400) => { throw new ApiError(message, status); };
class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function cookie(request, token = '', age = 0) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `organizer=${token}; Max-Age=${age}; Path=/admin/; HttpOnly; SameSite=Strict${secure}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/admin') return Response.redirect(new URL('/admin/', url), 308);
    if (url.pathname.startsWith(api)) {
      if ((request.method !== 'GET' || request.headers.has('Upgrade')) &&
          request.headers.get('Origin') !== url.origin) {
        return json({ error: '同じサイトから操作してください。' }, 403);
      }
      return env.ROSTER.getByName('reunion').fetch(request);
    }
    if (url.pathname === '/public-attendees.csv' || url.pathname === '/public-quiz.csv') {
      return publicFeed(url.pathname, env);
    }
    if (url.pathname.startsWith('/admin/')) {
      if (!['/admin/', '/admin/app.js', '/admin/style.css', '/admin/model.js'].includes(url.pathname)) {
        return new Response('Not Found', { status: 404, headers: secureHeaders });
      }
      const response = await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(secureHeaders)) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    }
    return env.ASSETS.fetch(request);
  },
};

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

async function input(request) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') fail('JSON が必要です。', 415);
  const reader = request.body?.getReader();
  if (!reader) fail('入力がありません。');
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 2_000_000) {
      await reader.cancel();
      fail('入力サイズが上限を超えました。', 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const data = JSON.parse(text + decoder.decode());
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  fail('入力形式を確認してください。');
}

const csvCell = value => {
  const str = String(value ?? '');
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(str) ? "'" + str : str;
  return '"' + safe.replaceAll('"', '""') + '"';
};

export class Roster extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name_key TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, person_id INTEGER NOT NULL, at TEXT NOT NULL,
        action TEXT NOT NULL, before_data TEXT, after_data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history_person ON history(person_id, id);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS failures (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS setup (id INTEGER PRIMARY KEY CHECK(id = 1));
    `);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    try {
      const route = new URL(request.url).pathname.slice(api.length);
      if (!this.env.ADMIN_PASSWORD) fail('管理ページの認証が未設定です。', 503);
      if (request.method === 'POST' && route === 'login') {
        return await this.login(request);
      }
      const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)organizer=([a-f\d]{64})(?:;|$)/)?.[1];
      const session = token && this.sql.exec('SELECT expires FROM sessions WHERE token = ? AND expires > ?', token, Date.now()).toArray()[0];
      if (!session) fail('ログインしてください。', 401);

      if (request.method === 'GET') {
        if (route === 'live' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
          const [client, server] = Object.values(new WebSocketPair());
          this.ctx.acceptWebSocket(server, [token]);
          server.serializeAttachment(session.expires);
          return new Response(null, { status: 101, webSocket: client });
        }
        if (route === 'people') return json({ people: this.people(), initialized: this.initialized() });
        if (route === 'csv') return this.exportCsv();
        if (/^history\/\d+$/.test(route)) {
          return json(this.sql.exec('SELECT at, action, before_data, after_data FROM history WHERE person_id = ? ORDER BY id DESC',
            Number(route.split('/')[1])).toArray());
        }
      }

      if (request.method === 'POST') {
        if (route === 'logout') {
          this.sql.exec('DELETE FROM sessions WHERE token = ?', token);
          for (const socket of this.ctx.getWebSockets(token)) socket.close(1000, 'Signed out');
          return json({}, 200, { 'Set-Cookie': cookie(request) });
        }
        if (['import', 'create', 'update'].includes(route)) {
          const data = await input(request);
          if (session.expires <= Date.now() ||
              !this.sql.exec('SELECT 1 FROM sessions WHERE token = ?', token).toArray().length) {
            fail('ログインしてください。', 401);
          }
          const result = this.ctx.storage.transactionSync(() => this.mutate(route, data));
          this.broadcast();
          return json(result);
        }
      }
      fail('ページが見つかりません。', 404);
    } catch (error) {
      return error instanceof ApiError
        ? json({ error: error.message }, error.status)
        : json({ error: 'サーバーで処理できませんでした。' }, 500);
    }
  }

  async login(request) {
    const { password } = await input(request);
    const encoder = new TextEncoder();
    const [actual, expected] = await Promise.all([
      crypto.subtle.digest('SHA-256', encoder.encode(field(password, 256, true))),
      crypto.subtle.digest('SHA-256', encoder.encode(this.env.ADMIN_PASSWORD)),
    ]);
    const now = Date.now();
    const token = this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM failures WHERE at <= ?', now - 15 * 60_000);
      if (this.sql.exec('SELECT count(*) AS n FROM failures').one().n >= 12) fail('試行回数の上限です。15分後に再試行してください。', 429);
      if (!crypto.subtle.timingSafeEqual(actual, expected)) {
        this.sql.exec('INSERT INTO failures VALUES (?)', now);
        return null;
      }
      this.sql.exec('DELETE FROM sessions WHERE expires <= ?', now);
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      this.sql.exec('INSERT INTO sessions VALUES (?, ?)', token, now + sessionAge * 1000);
      return token;
    });
    if (!token) fail('パスワードが違います。', 401);
    return json({}, 200, { 'Set-Cookie': cookie(request, token, sessionAge) });
  }

  people() {
    return this.sql.exec('SELECT id, data FROM people ORDER BY id').toArray()
      .map(({ id, data }) => ({ id, ...JSON.parse(data) }));
  }

  initialized() {
    return Boolean(this.sql.exec('SELECT id FROM setup').toArray().length);
  }

  mutate(route, data) {
    const at = new Date().toISOString();
    if (route === 'import') {
      if (this.initialized()) fail('初期名簿は登録済みです。', 409);
      if (!Array.isArray(data.people) || !data.people.length || data.people.length > 500) fail('初期名簿の形式を確認してください。');
      for (const person of data.people) this.insert(newPerson(person ?? {}), at, 'import');
      this.sql.exec('INSERT INTO setup VALUES (1)');
      return { count: data.people.length };
    }
    if (route === 'create') return this.insert(newPerson(data), at, 'create');

    if (!Number.isSafeInteger(data.id)) fail('参加者を選択してください。');
    const row = this.sql.exec('SELECT data FROM people WHERE id = ?', data.id).toArray()[0];
    if (!row) fail('該当者が見つかりません。', 404);
    const before = JSON.parse(row.data);
    if (data.version !== before.version) fail('他の端末で更新されました。最新の内容を確認してもう一度操作してください。', 409);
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
        if (keys.some(key => !events.some(event => event.key === key) || before[key] !== 'yes')) fail('参加予定の会のみ集金できます。');
        for (const key of keys) after[key + 'Paid'] ??= at;
        break;
      }
      case 'undo': {
        if (!events.some(({ key }) => key === data.event) || data.confirmed !== true) fail('取消の確認が必要です。');
        after[data.event + 'Paid'] = null;
        break;
      }
      case 'memo':
        after.memo = field(data.value, 2000);
        break;
      default:
        fail('操作を選択してください。');
    }
    if (JSON.stringify(after) !== row.data) {
      after.version++;
      this.sql.exec('UPDATE people SET data = ? WHERE id = ?', JSON.stringify(after), data.id);
      this.record(data.id, at, data.action, before, after);
    }
    return { id: data.id };
  }

  insert(person, at, action) {
    const key = normalize(person.name);
    if (this.sql.exec('SELECT id FROM people WHERE name_key = ?', key).toArray().length) fail('同じ氏名が登録済みです。', 409);
    const { id } = this.sql.exec('INSERT INTO people (name_key, data) VALUES (?, ?) RETURNING id', key, JSON.stringify(person)).one();
    this.record(id, at, action, null, person);
    return { id };
  }

  record(id, at, action, before, after) {
    this.sql.exec('INSERT INTO history (person_id, at, action, before_data, after_data) VALUES (?, ?, ?, ?, ?)',
      id, at, action, before && JSON.stringify(before), JSON.stringify(after));
  }

  broadcast() {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        if (socket.deserializeAttachment() > Date.now()) socket.send('change');
        else socket.close(1008, 'Session expired');
      } catch {
        // A disconnected client will reload on reconnect.
      }
    }
  }

  webSocketMessage(socket) {
    if (socket.deserializeAttachment() <= Date.now()) socket.close(1008, 'Session expired');
  }

  exportCsv() {
    const jst = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium' });
    const rows = this.people().map(person => [
      person.name, person.className, person.club, statuses[person.first], statuses[person.second],
      person.firstPaid ? jst.format(new Date(person.firstPaid)) : '',
      person.secondPaid ? jst.format(new Date(person.secondPaid)) : '', person.comment, person.memo,
    ]);
    rows.unshift(['氏名', 'クラス', '部活', '一次会', '二次会', '一次会集金日時（日本時間）', '二次会集金日時（日本時間）', '回答コメント', '集金メモ']);
    return new Response('\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n', {
      headers: { ...secureHeaders, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="reunion-collections.csv"' },
    });
  }
}

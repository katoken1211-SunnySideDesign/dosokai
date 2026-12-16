import { groupRoster, secondPartyRoster } from './roster.mjs';
import { canConfirm, transferEvents } from '../functions/transfers.mjs';
import { events, normalize, statuses, totals, unpaid } from '../functions/model.mjs';
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, initializeAuth, inMemoryPersistence, signInWithCustomToken, signOut } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getFirestore, onSnapshot } from 'firebase/firestore';

const $ = id => document.getElementById(id);
const yen = value => value.toLocaleString('ja-JP') + '円';
const time = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' });
const formatTime = value => time.format(new Date(value));
let people = [];
let listener;
let starting = false;
let firebase;
let online = false;
let busy = false;
let retry;
let refreshQueue = Promise.resolve();
let signedIn = false;
let generation = 0;
const drafts = new Map();
const cards = new Map();

function element(tag, text, props = {}) {
  const node = Object.assign(document.createElement(tag), props);
  if (text) node.textContent = text;
  return node;
}

function message(text = '') {
  $('message').textContent = text;
  $('message').hidden = !text;
}

function connection(connected) {
  online = connected;
  $('connection').hidden = connected || !signedIn;
  $('connection').textContent = '同期が切断されています。再接続するまで更新できません。';
  document.querySelectorAll('[data-write]').forEach(control => { control.disabled = !online || busy; });
}

async function api(path, data) {
  const response = await fetch('./api/' + path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
    ...(data === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  if (response.status === 401 && path !== 'login') showLogin();
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || 'サーバーと通信できませんでした。');
  }
  return response.json();
}

function showLogin() {
  generation++;
  signedIn = false;
  clearTimeout(retry);
  listener?.();
  listener = undefined;
  const auth = firebase?.auth;
  if (auth) signOut(auth).catch(() => {});
  people = [];
  drafts.clear();
  cards.clear();
  $('people').replaceChildren();
  $('absent-people').replaceChildren();
  $('absent-group').open = false;
  $('absent-group').hidden = true;
  lastSearch = '';
  $('summary').replaceChildren();
  $('transfer-list').replaceChildren();
  $('transfer-count').textContent = '';
  $('transfers').open = false;
  for (const id of ['create', 'import', 'login']) $(id).reset();
  $('search').value = '';
  setRosterMode('all');
  $('unpaid').checked = false;
  $('dashboard').hidden = true;
  $('login').hidden = false;
  connection(false);
}

function refresh() {
  const session = generation;
  const run = refreshQueue.then(async () => {
    if (session !== generation) return;
    const snapshot = await api('people');
    if (session !== generation) return;
    people = snapshot.people;
    $('setup').hidden = snapshot.initialized;
    $('login').hidden = true;
    $('dashboard').hidden = false;
    signedIn = true;
    renderSummary();
    renderTransfers(snapshot.transfers ?? []);
    renderPeople();
  });
  refreshQueue = run.catch(() => {});
  return run;
}

async function connect() {
  if (!signedIn || listener || starting || !navigator.onLine) return;
  starting = true;
  const session = generation;
  const retrySync = () => {
    listener?.();
    listener = undefined;
    connection(false);
    clearTimeout(retry);
    if (signedIn) retry = setTimeout(resync, 3000);
  };
  try {
    const { token, project, emulator } = await api('sync');
    if (session !== generation) return;
    if (!firebase) {
      let config = { projectId: project, apiKey: 'demo-key' };
      if (!emulator) {
        const response = await fetch('/__/firebase/init.json');
        if (!response.ok) throw new Error('Firebase の Web アプリ設定を確認してください。');
        config = await response.json();
        if (config.projectId !== project) throw new Error('Firebase のプロジェクト設定が一致しません。');
      }
      const app = initializeApp(config);
      const auth = initializeAuth(app, { persistence: inMemoryPersistence });
      const db = getFirestore(app);
      if (emulator) {
        connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
        connectFirestoreEmulator(db, '127.0.0.1', 8080);
      }
      firebase = { auth, db };
    }
    if (session !== generation) return;
    await signInWithCustomToken(firebase.auth, token);
    if (session !== generation) return;
    listener = onSnapshot(doc(firebase.db, 'reunionSync', 'revision'), { includeMetadataChanges: true }, snapshot => {
      if (session !== generation) return;
      if (snapshot.metadata.fromCache) {
        connection(false);
        return;
      }
      refresh().then(() => {
        if (session === generation) connection(navigator.onLine);
      }).catch(retrySync);
    }, retrySync);
  } catch {
    if (session === generation) retrySync();
  } finally {
    starting = false;
    if (session !== generation && signedIn) connect();
  }
}

async function resync() {
  if (!navigator.onLine) return;
  try {
    await refresh();
    connect();
  } catch (error) {
    if (signedIn) {
      connection(false);
      retry = setTimeout(resync, 3000);
    } else if (error.message !== 'ログインしてください。') {
      message(error.message);
    }
  }
}

function metric(label, value, className = '') {
  const item = element('div', '', { className });
  item.append(element('dt', label), element('dd', value));
  return item;
}

function renderTransfers(reports) {
  const list = $('transfer-list');
  const previous = new Map([...list.querySelectorAll('select')].map(s => [s.dataset.report, s.value]));
  $('transfer-count').textContent = '入金確認待ち ' + reports.length + '件';
  list.replaceChildren();
  if (!reports.length) {
    list.append(element('p', '確認待ちの振込報告はありません。'));
    return;
  }
  list.append(element('p', '銀行の明細で振込名義・日付・金額を確認し、名簿から参加者を選んでください。'));
  for (const report of reports) {
    const row = element('div', '', { className: 'transfer-row' });
    const eventNames = transferEvents(report.amount).map(e => e.label).join('・');
    const label = element('label', '照合先（参加・未集金の方のみ）');
    const select = element('select');
    select.dataset.report = report.id;
    const choices = people.filter(p => canConfirm(p, report.amount)).sort((a,b) => compare.compare(a.name,b.name));
    select.add(new Option(choices.length ? '参加者を選択' : '対象者なし・出欠や集金状況をご確認ください', ''));
    for (const p of choices) {
      select.add(new Option([p.name,p.className].filter(Boolean).join(' ／ '), p.id));
    }
    const match = choices.find(p => p.id === previous.get(report.id)) ||
      choices.find(p => normalize(p.name) === normalize(report.name));
    if (match) select.value = match.id;
    label.append(select);
    const review = (decision, person) => write('review-transfer', {
      decision, reportId: report.id, confirmed: true, id: person?.id, version: person?.version,
    });
    const actions = element('div', '', { className: 'quick' });
    actions.append(button('入金を確認', () => {
      const person = choices.find(p => p.id === select.value);
      if (!person) return select.reportValidity();
      if (confirm('銀行明細と照合しましたか？\n振込名義：' + report.payer + '\n' + report.date + '　' +
        yen(report.amount) + '\n' + person.name + 'さんの' + eventNames + 'を集金済みにします。')) {
        review('confirm', person);
      }
    }, 'primary'), button('重複・誤報として除外', () => {
      if (confirm(report.name + 'さんの報告を確認待ちから外しますか？ 集金状況は変わりません。')) review('dismiss');
    }));
    select.required = true;
    row.append(element('strong', report.name + '　' + yen(report.amount) + '（' + eventNames + '）'),
      element('span', '振込名義　' + report.payer), element('span', '振込日　' + report.date), label, actions);
    list.append(row);
  }
}

function renderSummary() {
  const { byEvent, expected, collected, remaining, progress } = totals(people);
  const cards = element('div', '', { className: 'summary-grid' });
  for (const { key, label, amount } of events) {
    const event = byEvent[key];
    const card = element('section', '', { className: 'summary-card summary-' + key });
    const heading = element('div', '', { className: 'summary-heading' });
    heading.append(element('h3', label), element('span', event.attendees + '名 × ' + yen(amount)));
    if (key === 'second') heading.append(element('span', '保留 ' + event.pending + '名'));
    const amounts = element('dl', '', { className: 'amounts' });
    amounts.append(metric('集金予定', yen(event.expected)), metric('集金済み', yen(event.collected), 'amount-paid'));
    const bar = element('progress', '', { max: 100, value: event.progress });
    bar.setAttribute('aria-label', label + 'の集金進捗');
    const footer = element('div', '', { className: 'summary-footer' });
    footer.append(element('span', '未集金 ' + yen(event.remaining)), element('strong', event.progress + '%'));
    card.append(heading, amounts, bar, footer);
    cards.append(card);
  }
  const overall = element('dl', '', { className: 'overall' });
  overall.append(metric('合計予定', yen(expected)), metric('合計集金済み', yen(collected)),
    metric('合計未集金', yen(remaining)), metric('全体進捗', progress + '%'));
  $('summary').replaceChildren(cards, overall);
}

const compare = new Intl.Collator('ja', { numeric: true });
const rank = { yes: 0, pending: 1, no: 2 };

let lastSearch = '';
let rosterMode = 'all';
function setRosterMode(mode) {
  rosterMode = mode;
  for (const control of $('roster-modes').querySelectorAll('button')) {
    control.setAttribute('aria-pressed', String(control.value === mode));
  }
}
for (const control of $('roster-modes').querySelectorAll('button')) {
  control.onclick = () => {
    setRosterMode(control.value);
    renderPeople();
  };
}
function renderPeople() {
  const search = normalize($('search').value);
  const sort = $('sort').value;
  const matches = people.filter(person =>
    [person.name, person.className, person.club].some(value => normalize(value).includes(search)) &&
    (!$('unpaid').checked || events.some(({ key }) => unpaid(person, key))));
  matches.sort((a, b) => {
    const ordered = sort === 'attendance'
      ? rank[a.first] - rank[b.first] || rank[a.second] - rank[b.second]
      : Number(!a[sort]) - Number(!b[sort]) || compare.compare(a[sort], b[sort]);
    return ordered || compare.compare(a.name, b.name) || compare.compare(a.id, b.id);
  });
  const visible = secondPartyRoster(matches, rosterMode);
  const inviteCount = secondPartyRoster(matches, 'invite').length;
  $('pending-total').textContent = secondPartyRoster(matches, 'pending').length + '名';
  $('invite-total').textContent = inviteCount + '名';
  const { active, absent, attending, pending } = groupRoster(visible);
  $('result').textContent = (visible.length === people.length ? '' : '該当 ' + visible.length + '名 ／ ') +
    '参加 ' + attending + '名 ・ 保留のみ ' + pending + '名 ・ 両方欠席 ' + absent.length + '名';
  if (rosterMode === 'pending') {
    $('result').textContent = '二次会保留 ' + visible.length + '名（うち一次会参加 ' + inviteCount + '名）';
  } else if (rosterMode === 'invite') {
    $('result').textContent = '声かけ対象 ' + visible.length + '名　一次会参加・二次会保留';
  }
  const group = $('absent-group');
  $('absent-count').textContent = '一次会・二次会ともに欠席（' + absent.length + '名）';
  if (search !== lastSearch || group.hidden) group.open = Boolean(search && absent.length);
  group.hidden = !absent.length;
  lastSearch = search;
  renderCards($('people'), active);
  renderCards($('absent-people'), absent);
  connection(online);
}

function renderCards(container, visible) {
  let cursor = container.firstChild;
  for (const person of visible) {
    let card = cards.get(person.id);
    if (card?.version !== person.version) {
      const previous = card;
      card = personCard(person, previous?.node.querySelector('details')?.open);
      if (previous?.node.parentNode === container) {
        if (cursor === previous.node) cursor = card.node;
        previous.node.replaceWith(card.node);
      }
      cards.set(person.id, card);
    }
    if (card.node !== cursor) container.insertBefore(card.node, cursor);
    cursor = card.node.nextSibling;
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }
}

function button(text, action, className = '') {
  const control = element('button', text, { type: 'button', className });
  control.dataset.write = '';
  control.addEventListener('click', action);
  return control;
}

function attendance(key, label, value) {
  const group = element('label', label);
  const select = element('select', '', { name: key });
  for (const [option, text] of Object.entries(statuses)) select.append(element('option', text, { value: option, defaultSelected: option === value }));
  select.value = value;
  group.append(select);
  return { group, select };
}

function personCard(person, open = false) {
  const update = (action, details = {}) => write('update', { id: person.id, version: person.version, action, ...details });
  const node = element('article', '', { className: 'panel card' });
  node.append(element('h2', person.name));
  const meta = [person.className, person.club].filter(Boolean).join(' ／ ');
  if (meta) node.append(element('p', meta, { className: 'meta' }));
  const grid = element('div', '', { className: 'grid' });
  for (const { key, label, amount } of events) {
    const event = element('div', '', { className: 'event event-' + key });
    const { group, select } = attendance(key, label + ' ' + yen(amount), person[key]);
    select.dataset.write = '';
    select.onchange = () => {
      const value = select.value;
      select.value = person[key];
      update('attendance', { event: key, value });
    };
    event.append(group);
    const paid = person[key + 'Paid'];
    if (person[key] === 'yes') {
      event.append(button(paid ? '集金済み・取消' : '未集金・集金確認', () => {
        if (!paid) update('collect', { event: key });
        else if (confirm(person.name + 'さんの' + label + 'の集金記録を取り消しますか？')) {
          update('undo', { event: key, confirmed: true });
        }
      }, paid ? 'paid' : 'unpaid'));
      if (paid) event.append(element('small', (person[key + 'Transfer'] ? '振込確認済み　' : '') + formatTime(paid)));
    } else {
      event.append(element('small', '集金対象外'));
    }
    grid.append(event);
  }
  node.append(grid);
  if (events.every(({ key }) => unpaid(person, key))) {
    node.append(button('まとめて集金 ' + yen(events.reduce((sum, event) => sum + event.amount, 0)),
      () => update('collect', { event: 'both' }), 'primary combined'));
  }

  const extra = element('details', '', { className: 'extra', open });
  extra.append(element('summary', person.memo ? '集金メモあり・回答コメント・履歴' : '集金メモ・回答コメント・履歴'));
  if (person.comment) {
    extra.append(element('strong', '回答コメント'), element('p', person.comment, { className: 'comment' }));
  }
  const form = element('form');
  const memoLabel = element('label', '集金係メモ');
  const memo = element('textarea', '', { maxLength: 2000, rows: 2 });
  memo.value = drafts.get(person.id)?.value ?? person.memo;
  const draft = () => {
    const previous = drafts.get(person.id);
    drafts.set(person.id, { value: memo.value, original: previous?.original ?? person.memo });
  };
  memo.oninput = draft;
  memoLabel.append(memo);
  const quick = element('div', '', { className: 'quick' });
  for (const value of ['後で支払う', '立替済み', '要確認']) {
    quick.append(button(value, () => {
      const next = [memo.value.trim(), value].filter(Boolean).join('\n');
      if (memo.value.split('\n').includes(value)) return;
      if (next.length > memo.maxLength) return message('集金メモの文字数が上限を超えています。');
      memo.value = next;
      draft();
    }));
  }
  const save = element('button', 'メモを保存', { className: 'primary' });
  save.dataset.write = '';
  form.append(memoLabel, quick, save);
  form.onsubmit = async event => {
    event.preventDefault();
    const original = drafts.get(person.id)?.original;
    if (original !== undefined && original !== person.memo &&
        !confirm('他の端末で集金メモが更新されました。\n現在の保存内容\n' + person.memo + '\n\n編集中のメモで置き換えますか？')) return;
    const value = memo.value;
    if (await update('memo', { value }) && drafts.get(person.id)?.value === value) drafts.delete(person.id);
  };
  const history = element('div', '', { className: 'history' });
  const showHistory = element('button', '更新履歴を表示', { type: 'button' });
  showHistory.onclick = async () => {
    try {
      const records = await api('history/' + person.id);
      history.replaceChildren(...records.map(record => {
        const changes = historyChanges(record);
        return element('p', formatTime(record.at) + '　' + changes);
      }));
    } catch (error) { message(error.message); }
  };
  extra.append(form, showHistory, history);
  node.append(extra);
  return { node, version: person.version };
}

function historyChanges(record) {
  const labels = { import: '初期登録', create: '参加者追加', attendance: '出欠変更',
    transfer: '振込入金確認', collect: '集金確認', undo: '集金取消', memo: '集金メモ更新' };
  if (!record.before_data) return labels[record.action];
  const before = JSON.parse(record.before_data);
  const after = JSON.parse(record.after_data);
  const changes = [];
  for (const { key, label } of events) {
    if (before[key] !== after[key]) changes.push(label + ' ' + statuses[before[key]] + ' → ' + statuses[after[key]]);
    if (before[key + 'Paid'] !== after[key + 'Paid']) changes.push(label);
  }
  if (before.memo !== after.memo) changes.push((before.memo || '空欄') + ' → ' + (after.memo || '空欄'));
  return [labels[record.action], ...changes].join('　');
}

async function write(path, data) {
  if (!online || busy) return false;
  busy = true;
  connection(online);
  message();
  try {
    await api(path, data);
  } catch (error) {
    message(error.message);
    return false;
  } finally {
    try { await refresh(); } catch { connection(false); }
    busy = false;
    connection(online);
  }
  return signedIn;
}

$('login').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  const data = Object.fromEntries(new FormData(form));
  form.reset();
  submit.disabled = true;
  message();
  try {
    await api('login', data);
    await resync();
  } catch (error) { message(error.message); }
  finally { submit.disabled = false; }
};
$('logout').onclick = async () => {
  try {
    await api('logout', {});
    showLogin();
    message();
  } catch (error) { message(error.message); }
};
$('create').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (await write('create', Object.fromEntries(new FormData(form)))) {
    form.reset();
    for (const { key } of events) form.elements[key].value = 'pending';
    $('add').open = false;
    $('search').value = '';
  setRosterMode('all');
  $('unpaid').checked = false;
    $('unpaid').checked = false;
    renderPeople();
  }
};
$('import').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    const file = form.elements.file.files[0];
    if (file.size > 2_000_000) throw new Error('初期名簿ファイルが大きすぎます。');
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.people)) throw new Error('初期名簿の形式を確認してください。');
    if (confirm(data.people.length + '名を初期名簿に登録しますか？') && await write('import', data)) form.reset();
  } catch (error) { message(error.message); }
};
for (const { key, label } of events) $('add-attendance').append(attendance(key, label, 'pending').group);
for (const id of ['search', 'sort', 'unpaid']) $(id).addEventListener('input', renderPeople);
window.addEventListener('offline', () => connection(false));
window.addEventListener('online', resync);
window.addEventListener('pageshow', resync);
document.addEventListener('visibilitychange', () => { if (!document.hidden && signedIn) {
    listener?.();
    listener = undefined;
    connection(false);
    resync();
  } });
connection(false);

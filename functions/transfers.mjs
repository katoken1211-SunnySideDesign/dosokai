import { events, unpaid } from './model.mjs';

export function validateTransfer(data, today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0,10)) {
  const { date, amount } = data;
  const clean = value => typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  const name = clean(data.name);
  const payer = clean(data.payer);
  if (!name || name.length > 80 || /[\p{Cc}\p{Cf}]/u.test(name) ||
      !/^[ァ-ヺー・ヴ A-Z0-9().-]{1,80}$/u.test(payer) ||
      !/[ァ-ヺA-Z]/u.test(payer) || typeof date !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(date) || date > today || date < '2026-01-01' ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date ||
      !transferEvents(amount).length) return null;
  return { name, payer, date, amount };
}

export function transferEvents(amount) {
  return amount === events.reduce((sum,e) => sum + e.amount, 0)
    ? events : events.filter(e => e.amount === amount);
}

export function canConfirm(person, amount) {
  const selected = transferEvents(amount);
  return selected.length > 0 && selected.every(e => unpaid(person, e.key));
}

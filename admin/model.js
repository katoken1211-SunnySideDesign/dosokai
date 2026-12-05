export const events = [
  { key: 'first', label: '一次会', amount: 8000 },
  { key: 'second', label: '二次会', amount: 5000 },
];
export const statuses = { yes: '参加', pending: '保留', no: '欠席' };
export const normalize = value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
export const unpaid = (person, key) => person[key] === 'yes' && !person[key + 'Paid'];

export function totals(people) {
  let expected = 0;
  let collected = 0;
  const counts = { first: 0, second: 0 };
  for (const person of people) {
    for (const { key, amount } of events) {
      if (person[key] !== 'yes') continue;
      counts[key]++;
      expected += amount;
      if (person[key + 'Paid']) collected += amount;
    }
  }
  return { counts, expected, collected, remaining: expected - collected,
    progress: expected ? Math.round(collected * 100 / expected) : 0 };
}

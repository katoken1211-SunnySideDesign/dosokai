export const events = [
  { key: 'first', label: '一次会', amount: 9000 },
  { key: 'second', label: '二次会', amount: 6000 },
];
export const statuses = { yes: '参加', pending: '保留', no: '欠席' };
export const normalize = value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
export const unpaid = (person, key) => person[key] === 'yes' && !person[key + 'Paid'];

function collectionAmounts(expected, collected) {
  return {
    expected, collected, remaining: expected - collected,
    progress: expected ? Math.round(collected * 100 / expected) : 0,
  };
}

export function totals(people) {
  const byEvent = Object.fromEntries(events.map(({ key, amount }) => {
    const attendees = people.filter(person => person[key] === 'yes');
    const pending = people.filter(person => person[key] === 'pending').length;
    const paid = attendees.filter(person => person[key + 'Paid']).length;
    return [key, { attendees: attendees.length, pending, ...collectionAmounts(attendees.length * amount, paid * amount) }];
  }));
  const expected = events.reduce((sum, { key }) => sum + byEvent[key].expected, 0);
  const collected = events.reduce((sum, { key }) => sum + byEvent[key].collected, 0);
  return { byEvent, ...collectionAmounts(expected, collected) };
}

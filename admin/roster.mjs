// Keep any undecided response in the main list.
export function groupRoster(rows) {
  const active = [], absent = [];
  let attending = 0;
  for (const person of rows) {
    if (person.first === 'no' && person.second === 'no') {
      absent.push(person);
    } else {
      active.push(person);
      if (person.first === 'yes' || person.second === 'yes') attending++;
    }
  }
  return { active, absent, attending, pending: active.length - attending };
}

// The caller's search, payment filter and ordering apply within each group.
export function secondPartyRoster(rows, mode) {
  if (mode === 'all') return rows;
  const pending = rows.filter(person => person.second === 'pending');
  const present = pending.filter(person => person.first === 'yes');
  return mode === 'invite' ? present : present.concat(pending.filter(person => person.first !== 'yes'));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { totals } from '../functions/model.mjs';

test('二次会の保留は一次会と独立して数え、集金額には含めない', () => {
  const people = [
    { first: 'yes', second: 'pending' },
    { first: 'no', second: 'pending' },
    { first: 'pending', second: 'yes', secondPaid: true },
    { first: 'yes', second: 'no' },
  ];
  const { second } = totals(people).byEvent;
  assert.equal(second.pending, 2);
  assert.equal(second.attendees, 1);
  assert.equal(second.expected, 5000);
  assert.equal(second.collected, 5000);
  people[0].second = 'yes';
  assert.equal(totals(people).byEvent.second.pending, 1);
  assert.equal(totals([]).byEvent.second.pending, 0);
});

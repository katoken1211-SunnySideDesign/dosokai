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
  assert.equal(second.expected, 6000);
  assert.equal(second.collected, 6000);
  people[0].second = 'yes';
  assert.equal(totals(people).byEvent.second.pending, 1);
  assert.equal(totals([]).byEvent.second.pending, 0);
});

test('両会の会費と合計額を集計する', () => {
  const result = totals([{ first: 'yes', second: 'yes', firstPaid: true }]);
  assert.equal(result.byEvent.first.expected, 9000);
  assert.equal(result.expected, 15000);
  assert.equal(result.collected, 9000);
  assert.equal(result.remaining, 6000);
});

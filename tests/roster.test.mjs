import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRoster, secondPartyRoster } from '../admin/roster.mjs';

test('全9通りで両方欠席だけを分離し、参加と保留の重複を防ぐ', () => {
  const choices = ['yes', 'pending', 'no'];
  const rows = choices.flatMap(first => choices.map(second => ({first,second})));
  const {active,absent,attending,pending} = groupRoster(rows);
  assert.deepEqual(absent,[{first:'no',second:'no'}]);
  assert.deepEqual(active,rows.slice(0,-1));
  assert.equal(attending,5);
  assert.equal(pending,3);
});
test('抽出結果と出欠変更後の集計を更新する', () => {
  const person = {first:'no',second:'no'};
  assert.equal(groupRoster([person]).active.length,0);
  person.second = 'pending';
  assert.equal(groupRoster([person]).pending,1);
  assert.equal(groupRoster([]).absent.length,0);
});

test('二次会保留の全員と一次会で声をかける対象を区別する', () => {
  const rows = ['no','pending','yes'].flatMap(first =>
    ['pending','yes','no'].map(second => ({ first, second })));
  assert.deepEqual(secondPartyRoster(rows,'pending'),[rows[6],rows[0],rows[3]]);
  assert.deepEqual(secondPartyRoster(rows,'invite'),[rows[6]]);
  rows[6].second = 'yes';
  assert.deepEqual(secondPartyRoster(rows,'invite'),[]);
  assert.equal(secondPartyRoster(rows,'pending').length,2);
  assert.equal(secondPartyRoster(rows,'all').length,9);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRoster } from '../admin/roster.mjs';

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

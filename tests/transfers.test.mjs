import test from 'node:test';
import assert from 'node:assert/strict';
import { canConfirm, validateTransfer } from '../functions/transfers.mjs';

const report = {name:'架空 太郎',payer:'ｶｸｳ ﾀﾛｳ',amount:9000,date:'2026-12-01'};
test('名義を正規化し、無関係な入力を保存しない', () => {
  assert.deepEqual(validateTransfer({...report,account:'unused'},report.date),{...report,payer:'カクウ タロウ'});
});
test('不正な振込報告を拒否する', () => {
  for (const invalid of [{date:'2026-02-30'},{date:'2026-12-02'},{name:' '},{payer:'1234'},{amount:1},{amount:'9000'}]) {
    assert.equal(validateTransfer({...report,...invalid},report.date),null);
  }
});
test('申告額に対応する会がすべて参加かつ未集金の場合のみ確認できる', () => {
  const p = {first:'yes',second:'pending'};
  assert.ok(canConfirm(p,9000));
  assert.ok(!canConfirm(p,15000));
  p.second = 'yes';
  assert.ok(canConfirm(p,15000));
  p.firstPaid = 'paid';
  assert.ok(!canConfirm(p,15000));
  assert.ok(canConfirm(p,6000));
});

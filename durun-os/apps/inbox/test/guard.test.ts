import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderKey } from '../src/guard.ts';

test('追加・削除・並べ替え・確認の増減・断られた理由の行で、鍵が変わる', () => {
  const rows = [{ id: 'a', asks: ['p1'] }, { id: 'b', asks: [] }];
  const base = orderKey(rows, undefined);
  assert.equal(orderKey([...rows], undefined), base);
  for (const other of [orderKey([...rows].reverse(), undefined), orderKey(rows.slice(1), undefined), orderKey([{ id: 'a', asks: ['p1', 'p2'] }, { id: 'b', asks: [] }], undefined), orderKey(rows, 'a')]) assert.notEqual(other, base);
});

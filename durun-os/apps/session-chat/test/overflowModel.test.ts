import assert from 'node:assert/strict';
import test from 'node:test';
import { fitCount } from '../src/overflowModel.ts';

test('全部入るときは、開くボタンの幅を取らない', () => {
  assert.equal(fitCount([40, 80, 120], 120, 20), 3);
});

test('入らないときは、開くボタンの幅を空けて入る数にする', () => {
  assert.equal(fitCount([40, 80, 120], 119, 20), 2);
  assert.equal(fitCount([40, 80, 120], 90, 20), 1);
  assert.equal(fitCount([40, 80, 120], 30, 20), 0);
});

test('開くボタンをいつも置くときは、全部入る幅でもその分を空ける', () => {
  assert.equal(fitCount([40, 80, 120], 120, 20, true), 2);
  assert.equal(fitCount([40, 80, 120], 140, 20, true), 3);
});

test('項目が無いときは 0', () => {
  assert.equal(fitCount([], 100, 20), 0);
});

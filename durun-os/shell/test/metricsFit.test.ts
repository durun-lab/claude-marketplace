import assert from 'node:assert/strict';
import test from 'node:test';
import { metricsFit } from '../src/metricsFit.ts';

test('窓が無ければ出す', () => {
  assert.equal(metricsFit(0, 180, 0), true);
});

test('出しても窓のボタンが読める幅を保てるときだけ出す', () => {
  assert.equal(metricsFit(695, 180, 5), true);
  assert.equal(metricsFit(694, 180, 5), false);
});

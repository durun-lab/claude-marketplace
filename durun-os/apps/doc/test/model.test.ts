import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewOf } from '../src/model.ts';

test('保存した表示を読み、形が違えば整形した表示にする', () => {
  assert.equal(viewOf({ view: 'source' }), 'source');
  for (const bad of [undefined, null, 1, 'source', { view: 'x' }]) assert.equal(viewOf(bad), 'rendered');
});

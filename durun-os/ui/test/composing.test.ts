import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onFieldKey } from '../src/composing.ts';

/** キーを 1 つ打ち、確定が呼ばれたかと、囲む側へ伝わったかを返す。 */
const press = (key: string, o: { isComposing?: boolean; keyCode?: number } = {}): { entered: boolean; passed: boolean } => {
  const r = { entered: false, passed: true };
  onFieldKey({ key, isComposing: false, keyCode: 0, ...o, stopPropagation: () => void (r.passed = false) }, () => void (r.entered = true));
  return r;
};

test('変換を確定する Enter と取り消す Esc は、入力欄の確定ややめるとして扱わない', () => {
  for (const o of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.deepEqual(press('Enter', o), { entered: false, passed: false });
    assert.deepEqual(press('Escape', o), { entered: false, passed: false });
  }
});

test('変換していないときの Enter は確定し、Esc とほかのキーは囲む側へそのまま渡す', () => {
  assert.deepEqual(press('Enter', { keyCode: 13 }), { entered: true, passed: true });
  assert.deepEqual(press('Escape', { keyCode: 27 }), { entered: false, passed: true });
  assert.deepEqual(press('a', { isComposing: true, keyCode: 229 }), { entered: false, passed: true });
});

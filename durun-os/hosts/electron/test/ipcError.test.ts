import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainReason } from '../src/ipcError.ts';

const wrapped = (thrown: string): string => `Error invoking remote method 'conversations:op': ${thrown}`;

test('IPC の前置きと例外の名前を外し、理由の文だけを残す', () => {
  assert.equal(plainReason(wrapped('Error: 戻せません')), '戻せません');
  assert.equal(plainReason(wrapped('TypeError: 読めません')), '読めません');
  assert.equal(plainReason(wrapped('TypeError [ERR_INVALID_ARG_TYPE]: 形が違います')), '形が違います');
  assert.equal(plainReason(wrapped('戻せません')), '戻せません');
});

test('前置きの無い文と、文の途中の Error はそのまま', () => {
  assert.equal(plainReason('戻せません'), '戻せません');
  assert.equal(plainReason(wrapped('Error: 保存に失敗: Error: ENOSPC')), '保存に失敗: Error: ENOSPC');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickLease } from '../src/panes.ts';
import type { PaneLease } from '../src/protocol.ts';

const NOW = 1_000_000;
const lease = (paneId: string, sessionId: string, expiresAt = NOW + 60_000): PaneLease => ({ paneId, sessionId, expiresAt, url: 'https://example.com/', title: paneId });

test('ホストがつながっていなければ断る', () => {
  assert.match(String(pickLease([lease('p1', 's1')], 's1', undefined, NOW, false)), /動いていません/);
});

test('貸しているペインが 1 枚なら pane を省ける', () => {
  assert.deepEqual(pickLease([lease('p1', 's1'), lease('p2', 's2')], 's1', undefined, NOW, true), lease('p1', 's1'));
});

test('ほかのセッションに貸したペインは使えない', () => {
  assert.match(String(pickLease([lease('p1', 's2')], 's1', undefined, NOW, true)), /貸しているブラウザペインはありません/);
  assert.match(String(pickLease([lease('p1', 's2'), lease('p2', 's1')], 's1', 'p1', NOW, true)), /貸していないか/);
});

test('期限の切れた貸し出しは使えない', () => {
  assert.match(String(pickLease([lease('p1', 's1', NOW)], 's1', undefined, NOW, true)), /貸しているブラウザペインはありません/);
});

test('複数枚を貸しているなら pane を求める', () => {
  const r = pickLease([lease('p1', 's1'), lease('p2', 's1')], 's1', undefined, NOW, true);
  assert.match(String(r), /p1.*p2/);
  assert.deepEqual(pickLease([lease('p1', 's1'), lease('p2', 's1')], 's1', 'p2', NOW, true), lease('p2', 's1'));
});

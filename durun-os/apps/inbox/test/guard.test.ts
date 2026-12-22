import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowBlock, createSettle, orderKey } from '../src/guard.ts';

const setup = () => {
  let due: (() => void) | undefined;
  let redrawn = 0;
  const settle = createSettle(() => void redrawn++, (fn) => ((due = fn), () => void (due = undefined)));
  return { settle, pass: () => due?.(), waiting: () => due !== undefined, redrawn: () => redrawn };
};
const key = (...ids: string[]): string => orderKey(ids.map((id) => ({ id, asks: [`${id}-p`] })), undefined);

test('並びが変わった描画から押せなくし、落ち着いたら描き直して押せるようにする', () => {
  const s = setup();
  assert.equal(s.settle.see(key('a', 'b')), false, '開いた直後も、出た瞬間の押し間違いを受けない');
  s.pass();
  assert.equal(s.redrawn(), 1);
  assert.equal(s.settle.see(key('a', 'b')), true);
  // 上の行に答えて行が詰まり、次の行が同じ位置に来る。
  assert.equal(s.settle.see(key('b')), false);
  s.pass();
  assert.equal(s.settle.see(key('b')), true);
});

test('待つ間に並びが元へ戻っても、待ち直す。画面を閉じたら待ちをやめる', () => {
  const s = setup();
  s.settle.see(key('a'));
  s.pass();
  assert.equal(s.settle.see(key('n', 'a')), false);
  assert.equal(s.settle.see(key('a')), false);
  s.settle.stop();
  assert.equal(s.waiting(), false);
});

test('追加・削除・並べ替え・確認の増減・断られた理由の行で、鍵が変わる', () => {
  const rows = [{ id: 'a', asks: ['p1'] }, { id: 'b', asks: [] }];
  const base = orderKey(rows, undefined);
  assert.equal(orderKey([...rows], undefined), base);
  for (const other of [orderKey([...rows].reverse(), undefined), orderKey(rows.slice(1), undefined), orderKey([{ id: 'a', asks: ['p1', 'p2'] }, { id: 'b', asks: [] }], undefined), orderKey(rows, 'a')]) assert.notEqual(other, base);
});

test('省略された要点は、広げるまで許せない。答えられない理由があれば、それを先に出す', () => {
  const open = { cut: false, body: false, read: false, settled: true };
  assert.equal(allowBlock(open), undefined);
  assert.match(allowBlock({ ...open, cut: true }) ?? '', /広げて/);
  assert.equal(allowBlock({ ...open, cut: true, read: true }), undefined);
  assert.match(allowBlock({ ...open, settled: false }) ?? '', /直後/);
  assert.equal(allowBlock({ no: '引き継ぎの途中です', cut: true, body: true, read: false, settled: false }), '引き継ぎの途中です');
});

test('書き込む中身があれば、要点が収まっていても広げるまで許せない', () => {
  const write = { cut: false, body: true, read: false, settled: true };
  assert.match(allowBlock(write) ?? '', /中身/);
  assert.equal(allowBlock({ ...write, read: true }), undefined);
});

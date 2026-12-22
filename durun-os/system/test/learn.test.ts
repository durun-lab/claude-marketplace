import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { InputSpec } from '@durun-os/sdk';
import { learnedInput, offerInput, offerKey, startLearn } from '../src/learn.ts';

let told: boolean[] = [];
(globalThis as Record<string, unknown>).window = { shell: { devices: { learn: (on: boolean) => told.push(on) } } };
beforeEach(() => void (told = []));

test('待っている間の最初の入力だけを取り込み、待っていなければ素通しする', () => {
  const got: (InputSpec | undefined)[] = [];
  assert.equal(offerKey('ctrl+k'), false);
  startLearn((i) => got.push(i));
  assert.equal(offerKey('ctrl+control'), true);
  assert.deepEqual(got, []);
  assert.equal(offerKey('ctrl+k'), true);
  assert.equal(offerInput({ kind: 'mouse', button: 'back' }), false);
  assert.deepEqual(got, [{ kind: 'key', key: 'ctrl+k' }]);
  assert.deepEqual(told, [true, false]);
});

test('Esc とやめる関数は、入力なしで終わる。後から待ったほうが勝つ', () => {
  const got: string[] = [];
  startLearn((i) => got.push(`a:${i?.kind}`));
  offerKey('escape');
  const stop = startLearn((i) => got.push(`b:${i?.kind}`));
  startLearn((i) => got.push(`c:${i?.kind}`));
  // 先に終わった待ちをやめても、いまの待ちは続く。
  stop();
  offerInput({ kind: 'osc', address: '/x' });
  assert.deepEqual(got, ['a:undefined', 'b:undefined', 'c:osc']);
});

test('機器の入力を割り当ての左辺にする。離す動きは取り込まない', () => {
  const midi = { kind: 'midi', msg: 'cc', number: 7, channel: 3, value: 64 } as const;
  assert.deepEqual(learnedInput({ ...midi, device: 'XONE:K2 MIDI' }), { kind: 'midi', msg: 'cc', number: 7, channel: 3, device: 'XONE:K2 MIDI' });
  assert.equal(learnedInput({ ...midi, value: 0 }), undefined);
  // 入力（MIDIIN2）と出力（MIDIOUT2）の両方のポート名に当たる名前にしないと、割り当てたパッドが点かない。
  assert.deepEqual(learnedInput({ ...midi, msg: 'note', number: 11, channel: 1, device: 'MIDIIN2 (LPX MIDI)' }), { kind: 'midi', msg: 'note', number: 11, device: 'LPX' });
  assert.deepEqual(learnedInput({ kind: 'osc', address: '/fader', value: 0.5 }), { kind: 'osc', address: '/fader' });
  assert.equal(learnedInput({ kind: 'osc', address: '/fader', value: 0 }), undefined);
});

test('上限まで待っても入力が来なければ、入力なしで終わり、次のキーを奪わない。取り込めたら上限の待ちをやめる', () => {
  const got: string[] = [];
  let due: (() => void) | undefined;
  const wait = (fn: () => void) => ((due = fn), () => void (due = undefined));
  startLearn((i) => got.push(`a:${i?.kind}`), wait);
  due?.();
  assert.equal(offerKey('ctrl+k'), false);
  startLearn((i) => got.push(`b:${i?.kind}`), wait);
  assert.equal(offerKey('ctrl+k'), true);
  assert.equal(due, undefined);
  assert.deepEqual(got, ['a:undefined', 'b:key']);
});

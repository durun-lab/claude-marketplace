// 入力の取り込み（Ableton Live の MIDI Map と同じ、次に届いた入力を割り当てる操作）。待つのは画面ごとに 1 つだけ。
// キーとマウスは待っている画面がそのまま受け、機器の入力はホストの窓の画面が受けてメイン経由で届ける。
import type { InputSpec } from '@durun-os/sdk';
import type { InputEvent } from './commands.ts';
import { deviceNameFor } from './midiProfiles.ts';

type Listener = (input: InputSpec | undefined) => void;
let waiting: Listener | undefined;
let cancelLimit: (() => void) | undefined;

/** 待つ上限。取り込みを押したまま忘れても、後のキーを奪い続けないように切り上げる。 */
export const LEARN_LIMIT_MS = 30_000;

type Later = (fn: () => void) => () => void;
const later: Later = (fn) => {
  const timer = setTimeout(fn, LEARN_LIMIT_MS);
  return () => clearTimeout(timer);
};

const finish = (input: InputSpec | undefined): void => {
  const fn = waiting;
  if (!fn) return;
  waiting = undefined;
  cancelLimit?.();
  cancelLimit = undefined;
  window.shell.devices.learn(false);
  fn(input);
};

/** 次の入力を待つ。先に待っていたほうは、入力なしで終わる。戻り値でやめる。やめたときと、上限まで待っても来なかったときも、入力なしで呼ぶ。wait は上限の待ちで、テストが差し替える。 */
export const startLearn = (fn: Listener, wait: Later = later): (() => void) => {
  finish(undefined);
  waiting = fn;
  window.shell.devices.learn(true);
  const stop = (): void => {
    if (waiting === fn) finish(undefined);
  };
  cancelLimit = wait(stop);
  return stop;
};

const MODIFIER_KEYS = ['control', 'alt', 'shift', 'meta', 'altgraph', 'process', 'dead', 'unidentified'];
const CANCEL_KEY = 'escape';

/** 待っている間のキー。修飾キーだけのときは続きを待ち、Esc はやめる。待っていたら真を返し、いつもの割り当てを動かさない。 */
export const offerKey = (chord: string): boolean => {
  if (!waiting) return false;
  const key = chord.split('+').at(-1) ?? '';
  if (chord === CANCEL_KEY) finish(undefined);
  else if (!MODIFIER_KEYS.includes(key)) finish({ kind: 'key', key: chord });
  return true;
};

export const offerInput = (input: InputSpec): boolean => {
  if (!waiting) return false;
  finish(input);
  return true;
};

/** 届いた機器の入力を、割り当て表の左辺にする。離す動き（値 0）は取り込まない。 */
export const learnedInput = (ev: InputEvent): InputSpec | undefined => {
  if (ev.kind === 'osc') return ev.value === 0 ? undefined : { kind: 'osc', address: ev.address };
  if (ev.kind !== 'midi' || ev.value === 0) return undefined;
  const { msg, number, channel, device } = ev;
  const known = device === undefined ? undefined : deviceNameFor(device);
  // プロファイルのある機器は、点灯の出力ポートにも当たる短い名前にし、チャンネルを省いて既定の割り当てと同じ形にする。
  if (known) return { kind: 'midi', msg, number, device: known };
  return { kind: 'midi', msg, number, channel, ...(device === undefined ? {} : { device }) };
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Binding, dispatchDeviceInput, invokeCommand, ledWants, oscStates, registerAppCommands } from '../src/commands.ts';
import { createMidi, type MidiAccessLike, type MidiInputLike, type MidiOutputLike, parseMidiMessage } from '../src/midi.ts';
import { MIDI_PROFILES } from '../src/midiProfiles.ts';
import { defaultDoc } from '../src/layout.ts';
import { DEFAULT_DEVICE_BINDINGS, registerSystemCommands, type SystemCtx } from '../src/systemCommands.ts';
import type { LayoutAction } from '../src/types.ts';

registerSystemCommands();

// ─── 偽の MIDIAccess ───────────────────────────────────────────────────────
const fakeIn = (id: string, name: string): MidiInputLike => ({ id, name, state: 'connected', onmidimessage: null });
const fakeOut = (id: string, name: string, log: number[][]): MidiOutputLike => ({ id, name, state: 'connected', send: (d) => void log.push([...d]) });
const fakeAccess = (inputs: MidiInputLike[], outputs: MidiOutputLike[]) => {
  const access = { inputs: { values: () => inputs }, outputs: { values: () => outputs }, onstatechange: null } as MidiAccessLike;
  return { access, plug: (i?: MidiInputLike, o?: MidiOutputLike) => (i && inputs.push(i), o && outputs.push(o), access.onstatechange?.({})) };
};
const press = (input: MidiInputLike, bytes: number[]) => input.onmidimessage?.({ data: new Uint8Array(bytes) });

const LPX_IN = 'MIDIIN2 (LPX MIDI)';
const LPX_OUT = 'MIDIOUT2 (LPX MIDI)';
const PROGRAMMER = [0xf0, 0x00, 0x20, 0x29, 0x02, 0x0c, 0x0e, 0x01, 0xf7];
const LIVE = [0xf0, 0x00, 0x20, 0x29, 0x02, 0x0c, 0x0e, 0x00, 0xf7];

test('note on・note off・velocity 0・CC を読む。channel は 1 から', () => {
  assert.deepEqual(parseMidiMessage([0x90, 11, 100], 'x'), { kind: 'midi', msg: 'note', number: 11, channel: 1, value: 100, device: 'x' });
  assert.equal(parseMidiMessage([0x90, 11, 0])?.value, 0);
  assert.deepEqual(parseMidiMessage([0x82, 60, 64]), { kind: 'midi', msg: 'note', number: 60, channel: 3, value: 0 });
  assert.deepEqual(parseMidiMessage([0xb0, 91, 127]), { kind: 'midi', msg: 'cc', number: 91, channel: 1, value: 127 });
  assert.equal(parseMidiMessage([0xe0, 0, 64]), undefined);
  assert.equal(parseMidiMessage([0xf8]), undefined);
});

test('入力が割り当て表を通ってコマンドを呼ぶ。離す動き（値 0）は呼ばない', async () => {
  const sent: LayoutAction[] = [];
  const ctx: SystemCtx = { doc: () => defaultDoc(), dispatch: (a) => sent.push(a), markSwitch: () => undefined, frontLeaves: () => [] };
  const input = fakeIn('i1', LPX_IN);
  const { access } = fakeAccess([input], []);
  const outcomes: unknown[] = [];
  const midi = createMidi({
    access,
    onInput: (ev) => void dispatchDeviceInput(DEFAULT_DEVICE_BINDINGS, ev, {}, ctx, { kind: 'device' }, async () => true).then((o) => outcomes.push(o)),
  });
  press(input, [0xb0, 93, 127]);
  press(input, [0xb0, 93, 0]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, [{ type: 'undo' }]);
  midi.close();
});

test('つまみの値は valueArg の range へ写る。機器名で絞れる', async () => {
  registerAppCommands('demo', [{ id: 'scroll', title: 'スクロール', args: [{ name: 'amount', type: 'number', range: [0, 10] }] }], (_id, args) => (got.push(args.amount as number), true));
  const got: number[] = [];
  const table: Binding[] = [{ input: { kind: 'midi', msg: 'cc', number: 7, device: 'XONE' }, command: 'demo.scroll', valueArg: 'amount' }];
  const dj = fakeIn('i2', 'XONE:K2 MIDI');
  const other = fakeIn('i3', 'Other Device');
  const { access } = fakeAccess([dj, other], []);
  createMidi({ access, onInput: (ev) => void dispatchDeviceInput(table, ev, {}, {}, { kind: 'device' }, async () => true) });
  press(dj, [0xb0, 7, 127]);
  press(dj, [0xb0, 7, 0]);
  press(other, [0xb0, 7, 64]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [10, 0]);
});

test('Launchpad X は 2 つ目のポートだけを使い、つないだときにプログラマーモードへ入る', () => {
  const log: number[][] = [];
  const dawIn = fakeIn('daw-in', 'LPX MIDI');
  const midiIn = fakeIn('m-in', LPX_IN);
  const { access } = fakeAccess([dawIn, midiIn], [fakeOut('daw-out', 'LPX MIDI', log), fakeOut('m-out', LPX_OUT, log)]);
  const midi = createMidi({ access, onInput: () => undefined });
  assert.deepEqual(midi.devices(), { inputs: [LPX_IN], outputs: [LPX_OUT] });
  assert.equal(dawIn.onmidimessage, null);
  assert.deepEqual(log, [PROGRAMMER]);
  midi.close();
  assert.deepEqual(log.at(-1), LIVE);
});

test('状態が変わった LED だけを送り、機器をつないだら全部送り直す', () => {
  const sent: LayoutAction[] = [];
  let doc = defaultDoc();
  const ctx: SystemCtx = { doc: () => doc, dispatch: (a) => sent.push(a), markSwitch: () => undefined, frontLeaves: () => [] };
  const log: number[][] = [];
  const { access, plug } = fakeAccess([], []);
  const midi = createMidi({ access, onInput: () => undefined });
  const wants = () => ledWants(DEFAULT_DEVICE_BINDINGS, {}, ctx);
  midi.setWants(wants());
  assert.deepEqual(log, []);

  plug(fakeIn('m-in', LPX_IN), fakeOut('m-out', LPX_OUT, log));
  // 初期化のあと、デスクトップ 1・2 は点き（1 が緑、2 が青）、無いデスクトップ 3〜8 は消灯。上の段のボタンは白。
  assert.deepEqual(log[0], PROGRAMMER);
  assert.deepEqual(log.find((m) => m[1] === 11), [0x90, 11, 21]);
  assert.deepEqual(log.find((m) => m[1] === 12), [0x90, 12, 45]);
  assert.deepEqual(log.find((m) => m[1] === 13), [0x90, 13, 0]);
  assert.deepEqual(log.find((m) => m[1] === 92), [0xb0, 92, 3]);
  const first = log.length;

  midi.setWants(wants());
  assert.equal(log.length, first);

  doc = { ...doc, windows: [{ ...(doc.windows[0] as (typeof doc.windows)[number]), workspace: 'ws2' }] };
  midi.setWants(wants());
  assert.deepEqual(log.slice(first), [[0x90, 11, 45], [0x90, 12, 21]]);

  // 抜いて挿し直すと、初期化から全部送り直す。
  const again: number[][] = [];
  plug(undefined, fakeOut('m-out2', LPX_OUT, again));
  assert.deepEqual(again.length > 8, true);
  midi.close();
});

test('Launchpad X の LED: 点灯・点滅・脈動・RGB・消灯のバイト列', () => {
  const p = MIDI_PROFILES.find((x) => x.id === 'launchpad-x');
  assert.ok(p);
  assert.deepEqual(p.led({ msg: 'note', number: 11 }, { on: true, color: 'red' }), [[0x90, 11, 5]]);
  assert.deepEqual(p.led({ msg: 'cc', number: 91 }, { on: true, color: 'blue', effect: 'pulse' }), [[0xb0, 91, 0], [0xb2, 91, 45]]);
  assert.deepEqual(p.led({ msg: 'note', number: 81 }, { on: true, color: 'green', effect: 'blink' }), [[0x90, 81, 0], [0x91, 81, 21]]);
  assert.deepEqual(p.led({ msg: 'note', number: 55 }, { on: true, color: '#ff8000' }), [[0xf0, 0x00, 0x20, 0x29, 0x02, 0x0c, 0x03, 0x03, 55, 127, 64, 0, 0xf7]]);
  assert.deepEqual(p.led({ msg: 'note', number: 55 }, { on: false }), [[0x90, 55, 0]]);
  assert.deepEqual(p.led({ msg: 'note', number: 55 }, undefined), [[0x90, 55, 0]]);
});

test('confirm のコマンドを機器から呼ぶと、確認を通ってから走る。断られたら走らない', async () => {
  let ran = 0;
  registerAppCommands('danger', [{ id: 'wipe', title: '全部消す', args: [], confirm: true }], () => (ran++, true));
  const table: Binding[] = [{ input: { kind: 'osc', address: '/wipe' }, command: 'danger.wipe' }];
  const ev = { kind: 'osc', address: '/wipe', value: 1 } as const;
  const asked: string[] = [];
  assert.equal(await dispatchDeviceInput(table, ev, {}, {}, { kind: 'device' }, async (c) => (asked.push(c.title), false)), undefined);
  assert.equal(ran, 0);
  assert.deepEqual(await dispatchDeviceInput(table, ev, {}, {}, { kind: 'device' }, async () => true), { ok: true });
  assert.equal(ran, 1);
  // 確認の印が無い呼び手（エージェントなど）は、これまでどおり断られる。
  assert.equal(invokeCommand('danger.wipe', {}, {}, { kind: 'agent' }).ok, false);
  assert.deepEqual(asked, ['全部消す']);
});

test('confirm の無いコマンドは確認を出さない', async () => {
  registerAppCommands('plain', [{ id: 'go', title: '行く', args: [] }], () => true);
  const table: Binding[] = [{ input: { kind: 'osc', address: '/go' }, command: 'plain.go' }];
  const r = await dispatchDeviceInput(table, { kind: 'osc', address: '/go', value: 1 }, {}, {}, { kind: 'device' }, async () => assert.fail('確認を出さない'));
  assert.deepEqual(r, { ok: true });
});

test('OSC へ返す値: ボタンは 0 か 1、値を受ける割り当てはいまの値を 0〜1 に写す。値が分からなければ送らない', () => {
  const ctx: SystemCtx = { doc: () => defaultDoc(), dispatch: () => undefined, markSwitch: () => undefined, frontLeaves: () => [] };
  registerAppCommands('mixer', [{ id: 'mute', title: 'ミュート', args: [] }, { id: 'level', title: '音量', args: [{ name: 'db', type: 'number', range: [-60, 0] }] }, { id: 'pan', title: '左右', args: [{ name: 'x', type: 'number', range: [0, 1] }] }], () => true, (id) => (id === 'mute' ? { on: true } : id === 'level' ? { on: true, value: -15 } : { on: true }));
  const osc = (address: string, command: string, extra: Partial<Binding> = {}): Binding => ({ input: { kind: 'osc', address }, command, ...extra });
  const table = [
    ...DEFAULT_DEVICE_BINDINGS,
    osc('/d1', 'desktop.goto', { args: { n: 1 } }),
    osc('/d2', 'desktop.goto', { args: { n: 2 } }),
    osc('/mute', 'mixer.mute'),
    osc('/level', 'mixer.level', { valueArg: 'db' }),
    osc('/pan', 'mixer.pan', { valueArg: 'x' }),
    osc('/off', 'mixer.mute', { when: 'inputFocus' }),
  ];
  assert.deepEqual(Object.fromEntries(oscStates(table, {}, ctx).map((s) => [s.address, s.value])), { '/durun/desktop/next': 0, '/durun/desktop/previous': 0, '/durun/desktop': 0, '/d1': 1, '/d2': 0, '/mute': 1, '/level': 0.75, '/off': 0 });
});

test('受ける葉がこの画面に無いときだけ、外の窓へ回す。確認を通った印も渡す', async () => {
  let answer: boolean | null = null;
  registerAppCommands('far', [{ id: 'go', title: '行く', args: [] }, { id: 'wipe', title: '消す', args: [], confirm: true }], () => answer);
  const table: Binding[] = ['go', 'wipe'].map((id) => ({ input: { kind: 'osc', address: `/${id}` }, command: `far.${id}` }));
  const relayed: unknown[] = [];
  const hit = (address: string, relay = async (id: string, _args: object, caller: object) => (relayed.push([id, caller]), { ok: true } as const)) =>
    dispatchDeviceInput(table, { kind: 'osc', address, value: 1 }, {}, {}, { kind: 'device', id: 'osc' }, async () => true, relay);
  assert.deepEqual(await hit('/go'), { ok: true });
  assert.deepEqual(await hit('/wipe'), { ok: true });
  assert.deepEqual(relayed, [['far.go', { kind: 'device', id: 'osc' }], ['far.wipe', { kind: 'device', id: 'osc', confirmed: true }]]);
  answer = false;
  assert.equal((await hit('/go'))?.ok, false);
  assert.equal(relayed.length, 2);
  answer = null;
  assert.equal((await dispatchDeviceInput(table, { kind: 'osc', address: '/go', value: 1 }, {}, {}, { kind: 'device' }, async () => true, async () => undefined))?.ok, false);
});

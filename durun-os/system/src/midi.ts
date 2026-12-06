// MIDI の入力（note・CC を割り当て表へ）と出力（コマンドの状態を LED へ）。素の TS で書き、MIDIAccess は差し込める形で受ける。
// 本物は画面の入口が navigator.requestMIDIAccess({ sysex: true }) の結果を渡し、テストは偽物を渡す。
import type { InputEvent, LedWant } from './commands.ts';
import { MIDI_PROFILES, type MidiProfile } from './midiProfiles.ts';

type MidiPortLike = { id: string; name?: string | null; state?: string };
export type MidiInputLike = MidiPortLike & { onmidimessage: ((e: { data: Uint8Array | number[] | null }) => void) | null };
export type MidiOutputLike = MidiPortLike & { send: (data: number[]) => void };
/** Web MIDI の MIDIAccess のうち、使う分だけ。 */
export type MidiAccessLike = {
  inputs: { values: () => Iterable<MidiInputLike> };
  outputs: { values: () => Iterable<MidiOutputLike> };
  onstatechange: ((e: unknown) => void) | null;
};

export type MidiInputEvent = Extract<InputEvent, { kind: 'midi' }>;

const STATUS_NOTE_OFF = 0x80;
const STATUS_NOTE_ON = 0x90;
const STATUS_CC = 0xb0;
const CHANNEL_MASK = 0x0f;

/** note on・note off・CC を読む。note on で velocity 0 は note off と同じ。channel は 1〜16。ほかのメッセージは undefined。 */
export const parseMidiMessage = (data: ArrayLike<number>, device?: string): MidiInputEvent | undefined => {
  if (data.length < 3) return undefined;
  const status = (data[0] as number) & 0xf0;
  const channel = ((data[0] as number) & CHANNEL_MASK) + 1;
  const number = data[1] as number;
  const value = data[2] as number;
  const named = device === undefined ? {} : { device };
  if (status === STATUS_NOTE_ON) return { kind: 'midi', msg: 'note', number, channel, value, ...named };
  if (status === STATUS_NOTE_OFF) return { kind: 'midi', msg: 'note', number, channel, value: 0, ...named };
  if (status === STATUS_CC) return { kind: 'midi', msg: 'cc', number, channel, value, ...named };
  return undefined;
};

type Options = {
  access: MidiAccessLike;
  onInput: (ev: MidiInputEvent) => void;
  profiles?: readonly MidiProfile[];
};

type LedDevice = { out: MidiOutputLike; profile: MidiProfile; sent: Map<string, string> };

const nameOf = (p: MidiPortLike): string => p.name ?? p.id;
const connected = (p: MidiPortLike): boolean => p.state === undefined || p.state === 'connected';

export const createMidi = (opts: Options) => {
  const profiles = opts.profiles ?? MIDI_PROFILES;
  const profileOfDevice = (name: string): MidiProfile | undefined => profiles.find((p) => p.device(name));
  /** プロファイルのある機器は、そのプロファイルが選ぶポートだけを使う。プロファイルの無い機器は全部のポートを使う。 */
  const usable = (name: string, dir: 'input' | 'output'): boolean => profileOfDevice(name)?.port(name, dir) ?? true;
  const listening = new Map<string, MidiInputLike>();
  const leds = new Map<string, LedDevice>();
  let wants: LedWant[] = [];

  const send = (d: LedDevice, msgs: readonly (readonly number[])[]): void => {
    for (const m of msgs) {
      try {
        d.out.send([...m]);
      } catch {
        // 抜けた直後の出力は投げる。onstatechange が来たら外す。
      }
    }
  };

  const key = (w: LedWant): string => `${w.msg}:${w.number}`;
  const appliesTo = (w: LedWant, d: LedDevice): boolean => w.device === undefined || nameOf(d.out).toLowerCase().includes(w.device.toLowerCase());

  /** 状態が前に送った値と違うものだけ送る。 */
  const flush = (d: LedDevice): void => {
    for (const w of wants) {
      if (!appliesTo(w, d)) continue;
      const k = key(w);
      const sig = JSON.stringify(w.state ?? null);
      if (d.sent.get(k) === sig) continue;
      d.sent.set(k, sig);
      send(d, d.profile.led({ msg: w.msg, number: w.number }, w.state));
    }
  };

  const scan = (): void => {
    const inputs = [...opts.access.inputs.values()].filter((i) => connected(i) && usable(nameOf(i), 'input'));
    for (const [id, input] of listening) {
      if (inputs.some((i) => i.id === id)) continue;
      input.onmidimessage = null;
      listening.delete(id);
    }
    for (const input of inputs) {
      if (listening.has(input.id)) continue;
      const name = nameOf(input);
      input.onmidimessage = (e) => {
        const ev = e.data && parseMidiMessage(e.data, name);
        if (ev) opts.onInput(ev);
      };
      listening.set(input.id, input);
    }
    const outputs = [...opts.access.outputs.values()].filter((o) => connected(o));
    for (const id of leds.keys()) if (!outputs.some((o) => o.id === id)) leds.delete(id);
    for (const out of outputs) {
      const profile = profiles.find((p) => p.device(nameOf(out)) && p.port(nameOf(out), 'output'));
      if (!profile || leds.has(out.id)) continue;
      // つながった機器は、初期化してから全部の状態を送り直す。
      const d: LedDevice = { out, profile, sent: new Map() };
      leds.set(out.id, d);
      send(d, profile.init ?? []);
      flush(d);
    }
  };

  opts.access.onstatechange = scan;
  scan();

  return {
    /** 評価し直した状態を渡す。変わったところだけ機器へ送る。 */
    setWants: (next: LedWant[]): void => {
      wants = next;
      for (const d of leds.values()) flush(d);
    },
    /** 聞いている入力と、LED を出している出力のポート名。 */
    devices: (): { inputs: string[]; outputs: string[] } => ({ inputs: [...listening.values()].map(nameOf), outputs: [...leds.values()].map((d) => nameOf(d.out)) }),
    /** 機器を元の動きへ戻して、聞くのをやめる。 */
    close: (): void => {
      opts.access.onstatechange = null;
      for (const i of listening.values()) i.onmidimessage = null;
      listening.clear();
      for (const d of leds.values()) send(d, d.profile.exit ?? []);
      leds.clear();
    },
  };
};

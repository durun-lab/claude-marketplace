// 機器ごとの決まり（プロファイル）。つないだときの初期化、使うポート、状態を LED のバイト列にする規則を持つ。素の TS で書く。
import type { CommandState } from './commands.ts';

export type MidiTarget = { msg: 'cc' | 'note'; number: number };

export type MidiProfile = {
  id: string;
  /** 割り当ての device に書く名前。入力と出力のどちらのポート名にも含まれる文字にする。 */
  match: string;
  /** この機器のポートか（使わないポートも含む）。 */
  device: (name: string) => boolean;
  /** この名前のポートを使うか。同じ機器の使わないポート（DAW 用など）は偽にする。 */
  port: (name: string, direction: 'input' | 'output') => boolean;
  /** 出力をつないだときに送る。 */
  init?: readonly (readonly number[])[];
  /** 閉じるときに送る。機器を元の動きへ戻す。 */
  exit?: readonly (readonly number[])[];
  /** 状態をメッセージ列にする。state が無いときは消灯。 */
  led: (target: MidiTarget, state: CommandState | undefined) => number[][];
};

// ─── Novation Launchpad X ───────────────────────────────────────────────
// 出典: Novation「Launchpad X Programmer's reference manual」
//   p.6-8 MIDI インターフェースと Programmer / Live mode switch、p.10 Programmer mode layout、
//   p.12 Colour palette、p.13-14 チャンネルによる点灯・点滅・脈動、p.15 LED lighting SysEx。
// Windows のポート名（MIDIIN2 (LPX MIDI) と MIDIOUT2 (LPX MIDI)）は Renoise の Duplex の対応表による。

const LPX_HEADER = [0xf0, 0x00, 0x20, 0x29, 0x02, 0x0c];
/** F0 00 20 29 02 0C 0E <mode> F7。mode は 0 が Live、1 が Programmer。 */
const lpxMode = (mode: 0 | 1): number[] => [...LPX_HEADER, 0x0e, mode, 0xf7];

/** パレット番号（p.12）。名前の色だけを使い、細かい色は RGB の SysEx で出す。 */
const LPX_PALETTE: Record<string, number> = { white: 3, red: 5, orange: 9, yellow: 13, green: 21, blue: 45 };
const LPX_DEFAULT_COLOR = 'white';

const NOTE_ON = 0x90;
const CC = 0xb0;
const CHANNEL_STATIC = 0;
const CHANNEL_FLASH = 1;
const CHANNEL_PULSE = 2;
/** RGB の各成分は 0〜127（p.15）。 */
const RGB_MAX = 127;

const parseHex = (color: string): [number, number, number] | undefined => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return undefined;
  return [1, 2, 3].map((i) => Math.round((parseInt(m[i] as string, 16) / 255) * RGB_MAX)) as [number, number, number];
};

const launchpadX: MidiProfile = {
  id: 'launchpad-x',
  match: 'LPX',
  // 2 つ目のインターフェースが LED とパッドの入出力（p.6）。Windows は MIDIIN2/MIDIOUT2 (LPX MIDI)、Mac は「LPX MIDI In/Out」、Linux は「MIDI 2」。
  // DAW 用の 1 つ目（Windows では名前が数字の無い「LPX MIDI」）は使わない。
  device: (name) => /LPX|Launchpad X/i.test(name),
  port: (name) => /MIDI(IN|OUT)2 \(LPX MIDI\)|LPX MIDI (In|Out)\b|Launchpad X MIDI 2/i.test(name) && !/DAW/i.test(name),
  init: [lpxMode(1)],
  exit: [lpxMode(0)],
  led: ({ msg, number }, state) => {
    const status = msg === 'cc' ? CC : NOTE_ON;
    // 消灯は静的な色 0。点滅・脈動の設定もこれで消える（p.14）。
    const off = [[status | CHANNEL_STATIC, number, 0]];
    if (!state?.on) return off;
    const rgb = state.color ? parseHex(state.color) : undefined;
    if (rgb) return [[...LPX_HEADER, 0x03, 0x03, number, ...rgb, 0xf7]];
    const color = LPX_PALETTE[state.color ?? LPX_DEFAULT_COLOR] ?? (LPX_PALETTE[LPX_DEFAULT_COLOR] as number);
    // 点滅は、静的な色（消灯）と指定の色を行き来する（p.13）。
    if (state.effect === 'blink') return [...off, [status | CHANNEL_FLASH, number, color]];
    if (state.effect === 'pulse') return [...off, [status | CHANNEL_PULSE, number, color]];
    return [[status | CHANNEL_STATIC, number, color]];
  },
};

export const MIDI_PROFILES: readonly MidiProfile[] = [launchpadX];

/** ポート名がプロファイルのある機器のものなら、割り当てに書く名前。名前がその文字を含まない環境（Linux など）では使わない。 */
export const deviceNameFor = (port: string): string | undefined => MIDI_PROFILES.find((p) => p.device(port) && port.toLowerCase().includes(p.match.toLowerCase()))?.match;

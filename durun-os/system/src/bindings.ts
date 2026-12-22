// 割り当ての上書きの表の読み替えと編集。素の TS で持ち、メイン（保存）と画面（一覧と編集）が同じ関数を使う。
// 既定の割り当ては書き換えず、`-` の行で外して自分の行を足す（VS Code の keybindings.json と同じ）。
import type { Binding, BindingRow, CommandDecl, InputSpec } from '@durun-os/sdk';
import { checkArgs, normalizeChord, whenError } from './commands.ts';

export type BindingsDoc = { version: 1; bindings: Binding[] };

const MIDI_MAX = 127;
const CHANNEL_MAX = 16;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const intIn = (v: unknown, min: number, max: number): boolean => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const optional = (v: unknown, ok: (v: unknown) => boolean): boolean => v === undefined || ok(v);
const text = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** 入力の形の誤り。正しければ undefined。 */
export const inputError = (i: unknown): string | undefined => {
  if (!record(i)) return '入力がありません';
  switch (i.kind) {
    case 'key':
    case 'global':
      return text(i.key) && normalizeChord(i.key as string).split('+').at(-1) ? undefined : 'キーがありません';
    case 'mouse':
      return i.button === 'back' || i.button === 'forward' ? undefined : 'マウスのボタンがありません';
    case 'midi':
      if (i.msg !== 'cc' && i.msg !== 'note') return 'MIDI の種類がありません';
      if (!intIn(i.number, 0, MIDI_MAX)) return `MIDI の番号は 0〜${MIDI_MAX} です`;
      if (!optional(i.channel, (v) => intIn(v, 1, CHANNEL_MAX))) return `MIDI のチャンネルは 1〜${CHANNEL_MAX} です`;
      return optional(i.device, text) ? undefined : 'MIDI の機器がありません';
    case 'osc':
      return typeof i.address === 'string' && /^\/[^\s#*,?[\]{}]+$/.test(i.address) ? undefined : 'OSC のアドレスは / で始めます';
    default:
      return '入力がありません';
  }
};

const isBinding = (b: unknown): b is Binding =>
  record(b) && !inputError(b.input) && text(b.command) && optional(b.args, record) && optional(b.when, (v) => typeof v === 'string') && optional(b.valueArg, text);

/** ファイルや画面から来た行のうち、読めるものだけを残す。1 行の誤りで残りの割り当てを失わないため。 */
export const readBindings = (rows: unknown): Binding[] => (Array.isArray(rows) ? rows.filter(isBinding) : []);

export const parseBindingsDoc = (raw: unknown): BindingsDoc => ({ version: 1, bindings: record(raw) && raw.version === 1 ? readBindings(raw.bindings) : [] });

// ─── 入力の比べ方 ───────────────────────────────────────────────────────

const includes = (name: string, part: string): boolean => name.toLowerCase().includes(part.toLowerCase());

/** wide に当たる入力が、narrow に当たる入力を全部含むか。 */
export const covers = (wide: InputSpec, narrow: InputSpec): boolean => {
  if ((wide.kind === 'key' || wide.kind === 'global') && (narrow.kind === 'key' || narrow.kind === 'global')) return wide.kind === narrow.kind && normalizeChord(wide.key) === normalizeChord(narrow.key);
  if (wide.kind === 'midi' && narrow.kind === 'midi') {
    const device = wide.device === undefined || (narrow.device !== undefined && includes(narrow.device, wide.device));
    return device && wide.msg === narrow.msg && wide.number === narrow.number && (wide.channel === undefined || wide.channel === narrow.channel);
  }
  if (wide.kind === 'mouse' && narrow.kind === 'mouse') return wide.button === narrow.button;
  return wide.kind === 'osc' && narrow.kind === 'osc' && wide.address === narrow.address;
};

/** 1 つの入力が両方に当たりうるか。片方だけがチャンネルや機器を絞る組も重なる。 */
const overlaps = (a: InputSpec, b: InputSpec): boolean => {
  if (a.kind !== 'midi' || b.kind !== 'midi') return covers(a, b);
  const channel = a.channel === undefined || b.channel === undefined || a.channel === b.channel;
  const device = a.device === undefined || b.device === undefined || includes(a.device, b.device) || includes(b.device, a.device);
  return channel && device && a.msg === b.msg && a.number === b.number;
};

/** 書き方の揺れ（修飾キーの順、項目の順、空の引数）をそろえた形。同じ割り当てかを比べるのに使う。 */
const canonical = (b: Binding): string => {
  const i = b.input;
  const input = i.kind === 'key' || i.kind === 'global' ? { ...i, key: normalizeChord(i.key) } : i;
  const sorted = (o: object): [string, unknown][] => Object.entries(o).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1));
  return JSON.stringify([sorted(input), b.command, sorted(b.args ?? {}), b.when?.trim() ?? '', b.valueArg ?? '']);
};
const same = (a: Binding, b: Binding): boolean => canonical(a) === canonical(b);
const does = (b: Binding): string => JSON.stringify([b.command, JSON.parse(canonical(b))[2], b.valueArg ?? '']);

const isRemoval = (b: Binding): boolean => b.command.startsWith('-');
const removes = (r: Binding, b: Binding): boolean => isRemoval(r) && r.command.slice(1) === b.command && covers(r.input, b.input);

// ─── 一覧と編集 ─────────────────────────────────────────────────────────

/** 行の id。中身から決めるので、表が書き換わっても同じ割り当ては同じ id になる。 */
export const rowId = (source: BindingRow['source'], b: Binding): string => `${source}:${canonical(b)}`;

/** 既定と上書きを、一覧の行に並べる。上書きの `-` の行は行にせず、外した相手の removed にする。 */
export const bindingRows = (defaults: readonly Binding[], overrides: readonly Binding[]): BindingRow[] => {
  const table = [...defaults, ...overrides];
  return table.flatMap((binding, i) => {
    if (isRemoval(binding)) return [];
    const source = i < defaults.length ? ('default' as const) : ('user' as const);
    return [{ id: rowId(source, binding), binding, source, removed: table.slice(i + 1).some((r) => removes(r, binding)) }];
  });
};

/** 同じ入力で違うことをする割り当て。when は比べない（VS Code の「同じキーの割り当て」と同じ）。 */
export const bindingConflicts = (rows: readonly BindingRow[], binding: Binding, except?: string): BindingRow[] =>
  rows.filter((r) => r.id !== except && !r.removed && overlaps(r.binding.input, binding.input) && does(r.binding) !== does(binding));

/** 外した既定の行を戻す。同じ `-` の行に外されていたほかの行も戻る。 */
export const restoreBinding = (overrides: readonly Binding[], row: BindingRow): Binding[] => overrides.filter((r) => !removes(r, row.binding));

export const removeBinding = (overrides: readonly Binding[], row: BindingRow): Binding[] => {
  if (row.source === 'user') return overrides.filter((b) => !same(b, row.binding));
  // `-` の行は先頭に置く。後ろに置くと、同じ入力とコマンドで引数だけ変えた自分の行まで外れる。
  return [{ input: row.binding.input, command: `-${row.binding.command}` }, ...overrides];
};

/** 割り当てを足す。replace があればその行と入れ替える。 */
export const saveBinding = (defaults: readonly Binding[], overrides: readonly Binding[], binding: Binding, replace?: BindingRow): Binding[] => {
  if (replace && !replace.removed && same(replace.binding, binding)) return [...overrides];
  const rest = replace && !replace.removed ? removeBinding(overrides, replace) : [...overrides];
  const byDefault = bindingRows(defaults, rest).find((r) => r.source === 'default' && same(r.binding, binding));
  // 既定と同じ形に戻したときは、自分の行を持たずに既定を生かす。
  if (byDefault) return byDefault.removed ? restoreBinding(rest, byDefault) : rest;
  return [...rest.filter((b) => !same(b, binding)), binding];
};

/** この形で保存できない理由。引数は、入力の値を受ける分を除いて、コマンドの宣言と照らす。 */
export const bindingProblem = (b: Binding, decl: CommandDecl | undefined): string | undefined => {
  if (!decl) return 'コマンドがありません';
  const input = inputError(b.input);
  if (input) return input;
  if (b.valueArg && !(b.input.kind === 'midi' || b.input.kind === 'osc')) return '値を渡せるのは MIDI と OSC の入力です';
  if (b.valueArg && decl.args.find((a) => a.name === b.valueArg)?.type !== 'number') return '入力の値を受ける引数がありません';
  const args = decl.args.filter((a) => a.name !== b.valueArg);
  return checkArgs(args, b.args ?? {}) ?? (b.when ? whenError(b.when) : undefined);
};

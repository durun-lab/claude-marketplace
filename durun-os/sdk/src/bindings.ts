// 「入力 → コマンドと引数」の割り当ての契約。キー・マウス・MIDI・OSC を同じ形で持つ（VS Code の keybindings に倣う）。
import type { CommandArg } from './index.ts';
import type { Unwatch } from './sessions.ts';

/** マウスの進む・戻るボタン（ボタン 4・5）。VS Code と同じく、キーと同じ割り当て表で扱う。 */
export type MouseButton = 'back' | 'forward';

/** 機器やボタンへ返すコマンドの状態（Stream Deck の setState に倣う）。color は名前（red・green・blue・yellow・orange・white）か #rrggbb。 */
export type CommandState = {
  on: boolean;
  color?: string;
  effect?: 'blink' | 'pulse';
  /** OSC で送り返す値。入力の値を受ける割り当てでは、その引数の range の中のいまの値。ほかの割り当てでは 0〜1 で、省くと on なら 1。 */
  value?: number;
};

/** 割り当て表の左辺。key はキーボード、global は OS 全体のショートカット（同じ書き方でホストが受ける）。 */
export type InputSpec =
  | { kind: 'key' | 'global'; key: string }
  /** channel は 1〜16。device は入力ポートの名前に含まれる文字。省くと、どのチャンネル・どの機器にも当たる。 */
  | { kind: 'midi'; msg: 'cc' | 'note'; number: number; channel?: number; device?: string }
  | { kind: 'osc'; address: string }
  | { kind: 'mouse'; button: MouseButton };

export type Binding = {
  input: InputSpec;
  /** `-` を前に付けると、同じ入力の同じコマンドの前の割り当てを外す（VS Code の keybindings と同じ）。 */
  command: string;
  args?: Record<string, unknown>;
  when?: string;
  /** 入力の値を受ける引数の名前。コマンドの range に写して渡す。 */
  valueArg?: string;
};

/** 一覧の 1 行。default は既定の表とアプリの宣言、user は人が足した割り当て。removed は人が外した割り当てで、元に戻せるよう一覧に残す。 */
export type BindingRow = {
  id: string;
  binding: Binding;
  source: 'default' | 'user';
  removed: boolean;
};

/** 割り当てられるコマンド。app はアプリのコマンドのときのアプリの名前。 */
export type BindableCommand = { id: string; title: string; app?: string; args: readonly CommandArg[] };

/** 割り当て表の読み書き。値の権威はメインが持ち、書き換えは全部の窓に届く。 */
export type BindingsHost = {
  commands: () => BindableCommand[];
  rows: () => BindingRow[];
  /** binding と同じ入力で、違うことをする割り当て。except は編集中の行で、数えない。 */
  conflicts: (binding: Binding, except?: string) => BindingRow[];
  /** この形で保存できない理由。無ければ保存できる。 */
  problem: (binding: Binding) => string | undefined;
  /** 保存した行の id を返す。except を渡すと、その行を置き換える（既定の行なら外してから足す）。 */
  save: (binding: Binding, replace?: string) => string;
  remove: (id: string) => void;
  /** 外した割り当てを元に戻す。 */
  restore: (id: string) => void;
  /** 次に届いたキー・マウス・MIDI・OSC の入力を 1 つ取り込む。待つ間、その入力は割り当てを動かさない。Esc か戻り値の関数でやめたとき、葉が見えなくなったとき、待つ上限を過ぎたときは、入力なしで呼ぶ。 */
  learn: (fn: (input: InputSpec | undefined) => void) => () => void;
  onChange: (fn: () => void) => Unwatch;
};

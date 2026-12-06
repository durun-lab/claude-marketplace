// コマンドと「入力 → コマンドと引数」の割り当て表。VS Code のコマンドと keybindings、when 句に倣う。素の TS で書く。
import type { CommandArg, CommandDecl } from '@durun-os/sdk';

/** 呼び手の種別。人間以外から confirm のコマンドを呼ぶときは、呼ぶ側が人間の確認を通す。 */
export type Caller = {
  kind: 'human' | 'device' | 'agent' | 'workflow';
  id?: string;
  /** 人間が確認の画面で許した呼び出し。confirm のコマンドを人間以外が呼べるのは、この印があるときだけ。 */
  confirmed?: true;
};

/** 機器やボタンへ返すコマンドの状態（Stream Deck の setState に倣う）。color は名前（red・green・blue・yellow・orange・white）か #rrggbb。 */
export type CommandState = { on: boolean; color?: string; effect?: 'blink' | 'pulse' };

/** run が false を返したら、効かなかったものとして扱う（キーを OS やページに返すため）。 */
export type Command<C = unknown> = CommandDecl & {
  run?: (args: Record<string, unknown>, ctx: C, caller: Caller) => boolean | string | null | void;
  /** 割り当てた引数で呼んだときの状態。機器の LED に映す。無ければ消灯。 */
  state?: (args: Record<string, unknown>, ctx: C) => CommandState | undefined;
};

// ─── 引数 ───────────────────────────────────────────────────────────────

/** 引数が宣言どおりなら undefined、違うなら理由を返す。 */
export const checkArgs = (decl: readonly CommandArg[], args: Record<string, unknown>): string | undefined => {
  for (const a of decl) {
    const v = args[a.name];
    if (v === undefined) {
      if (!a.optional) return `${a.name} が要ります`;
      continue;
    }
    if (typeof v !== a.type || (a.type === 'number' && !Number.isFinite(v))) return `${a.name} は ${a.type} です`;
    if (a.enum && !a.enum.includes(v as string)) return `${a.name} は ${a.enum.join('・')} のどれかです`;
  }
  return undefined;
};

/** 入力の範囲 from の値を、引数の range へ線形に写す。範囲の外は端に寄せる。 */
export const scaleToRange = (value: number, from: readonly [number, number], to: readonly [number, number]): number => {
  const [a, b] = from;
  const t = a === b ? 0 : Math.min(1, Math.max(0, (value - a) / (b - a)));
  return to[0] + t * (to[1] - to[0]);
};

// ─── 入力 ───────────────────────────────────────────────────────────────

/** マウスの進む・戻るボタン（ボタン 4・5）。VS Code と同じく、キーと同じ割り当て表で扱う。 */
export type MouseButton = 'back' | 'forward';

/** 割り当て表の左辺。key はキーボード、global は OS 全体のショートカット（同じ書き方でホストが受ける）。 */
export type InputSpec =
  | { kind: 'key' | 'global'; key: string }
  | { kind: 'midi'; msg: 'cc' | 'note'; number: number; channel?: number; device?: string }
  | { kind: 'osc'; address: string }
  | { kind: 'mouse'; button: MouseButton };

/** 実際に届いた入力。value はつまみやフェーダーの値で、ボタンやキーには無い。 */
export type InputEvent =
  | { kind: 'key' | 'global'; key: string }
  | { kind: 'midi'; msg: 'cc' | 'note'; number: number; channel: number; value: number; device?: string }
  | { kind: 'osc'; address: string; value: number }
  | { kind: 'mouse'; button: MouseButton };

/** 入力の値の範囲。MIDI は 0〜127、OSC は 0〜1（TouchOSC の既定）。 */
const INPUT_RANGE = { midi: [0, 127], osc: [0, 1] } as const;

export type Binding = {
  input: InputSpec;
  /** `-` を前に付けると、同じ入力の同じコマンドの前の割り当てを外す（VS Code の keybindings と同じ）。 */
  command: string;
  args?: Record<string, unknown>;
  when?: string;
  /** 入力の値を受ける引数の名前。コマンドの range に写して渡す。 */
  valueArg?: string;
};

const KEY_ALIAS: Record<string, string> = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down', esc: 'escape', ' ': 'space' };
const MODIFIERS = ['ctrl', 'alt', 'shift', 'meta'] as const;

/** `Ctrl+Alt+ArrowRight` のような書き方を、修飾キーを固定の順にした小文字へそろえる。 */
export const normalizeChord = (chord: string): string => {
  const parts = chord.toLowerCase().split('+').map((s) => s.trim());
  const key = parts.pop() ?? '';
  const mods = MODIFIERS.filter((m) => parts.includes(m));
  return [...mods, KEY_ALIAS[key] ?? key].join('+');
};

type KeyLike = { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };

/** キーボードの event を割り当て表の key と同じ書き方にする。 */
export const chordOf = (e: KeyLike): string => {
  const mods = MODIFIERS.filter((m) => e[`${m}Key` as const]);
  return normalizeChord([...mods, e.key === '+' ? 'plus' : e.key].join('+'));
};

const inputMatches = (spec: InputSpec, ev: InputEvent): boolean => {
  if ((spec.kind === 'key' || spec.kind === 'global') && (ev.kind === 'key' || ev.kind === 'global')) return spec.kind === ev.kind && normalizeChord(spec.key) === ev.key;
  if (spec.kind === 'midi' && ev.kind === 'midi') {
    // device はポート名に含まれる文字。機器を絞らない割り当てはどの機器の入力にも当たる。
    const named = spec.device === undefined || (ev.device ?? '').toLowerCase().includes(spec.device.toLowerCase());
    return named && spec.msg === ev.msg && spec.number === ev.number && (spec.channel === undefined || spec.channel === ev.channel);
  }
  if (spec.kind === 'mouse' && ev.kind === 'mouse') return spec.button === ev.button;
  return spec.kind === 'osc' && ev.kind === 'osc' && spec.address === ev.address;
};

// ─── when 句 ─────────────────────────────────────────────────────────────

export type ContextKeys = Record<string, string | number | boolean | undefined>;

type Tok = { t: 'id' | 'str' | 'num' | 'op' | 'lp' | 'rp'; v: string };

const tokenize = (src: string): Tok[] => {
  const re = /\s*(?:(\()|(\))|(&&|\|\||==|!=|>=|<=|>|<|!)|'([^']*)'|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w.]*))/y;
  const out: Tok[] = [];
  while (re.lastIndex < src.length) {
    if (/^\s*$/.test(src.slice(re.lastIndex))) break;
    const m = re.exec(src);
    if (!m) throw new Error(`when を読めません: ${src}`);
    if (m[1]) out.push({ t: 'lp', v: '(' });
    else if (m[2]) out.push({ t: 'rp', v: ')' });
    else if (m[3]) out.push({ t: 'op', v: m[3] });
    else if (m[4] !== undefined) out.push({ t: 'str', v: m[4] });
    else if (m[5]) out.push({ t: 'num', v: m[5] });
    else out.push({ t: 'id', v: m[6] as string });
  }
  return out;
};

type Value = string | number | boolean | undefined;
type Expr = (k: ContextKeys) => Value;

/** 優先順位は ! が一番強く、比較、&&、|| の順（VS Code と同じ）。 */
const parse = (src: string): Expr => {
  const toks = tokenize(src);
  let i = 0;
  const peek = (): Tok | undefined => toks[i];
  const isOp = (v: string): boolean => peek()?.t === 'op' && peek()?.v === v;
  const atom = (): Expr => {
    const tok = toks[i++];
    if (!tok) throw new Error(`when が途中で終わっています: ${src}`);
    if (tok.t === 'lp') {
      const e = or();
      if (toks[i++]?.t !== 'rp') throw new Error(`) がありません: ${src}`);
      return e;
    }
    if (tok.t === 'str') return () => tok.v;
    if (tok.t === 'num') return () => Number(tok.v);
    if (tok.t === 'id') return tok.v === 'true' ? () => true : tok.v === 'false' ? () => false : (k) => k[tok.v];
    throw new Error(`when の ${tok.v} の位置が違います: ${src}`);
  };
  const not = (): Expr => {
    if (isOp('!')) {
      i++;
      const e = not();
      return (k) => !e(k);
    }
    return cmp();
  };
  const cmp = (): Expr => {
    const l = atom();
    const op = peek();
    if (op?.t !== 'op' || !['==', '!=', '>', '>=', '<', '<='].includes(op.v)) return l;
    i++;
    const r = atom();
    return (k) => {
      const a = l(k);
      const b = r(k);
      if (op.v === '==') return String(a) === String(b);
      if (op.v === '!=') return String(a) !== String(b);
      const x = Number(a);
      const y = Number(b);
      return op.v === '>' ? x > y : op.v === '>=' ? x >= y : op.v === '<' ? x < y : x <= y;
    };
  };
  const and = (): Expr => {
    let e = not();
    while (isOp('&&')) {
      i++;
      const l = e;
      const r = not();
      e = (k) => !!l(k) && !!r(k);
    }
    return e;
  };
  const or = (): Expr => {
    let e = and();
    while (isOp('||')) {
      i++;
      const l = e;
      const r = and();
      e = (k) => !!l(k) || !!r(k);
    }
    return e;
  };
  const e = or();
  if (i < toks.length) throw new Error(`when の余りがあります: ${src}`);
  return e;
};

const compiled = new Map<string, Expr | undefined>();

/** when を評価する。無ければ真、読めなければ偽（壊れた上書きが、効かせたくない場面で効かないように）。 */
export const evalWhen = (when: string | undefined, keys: ContextKeys): boolean => {
  if (when === undefined || when.trim() === '') return true;
  if (!compiled.has(when)) {
    try {
      compiled.set(when, parse(when));
    } catch {
      compiled.set(when, undefined);
    }
  }
  return !!compiled.get(when)?.(keys);
};

// ─── 表の解決 ───────────────────────────────────────────────────────────

export type Resolved = {
  command: string;
  args: Record<string, unknown>;
  /** 割り当てが入力の値を受ける引数。無い割り当てでは、値 0（離した）を呼ばない合図に使う。 */
  valueArg?: string;
};

/**
 * 入力に当たる割り当てを、表の後ろから探す（後から足した割り当てが勝つ）。
 * when が偽の割り当ては飛ばして前のものを見る。`-` 付きは、前の同じ入力・同じコマンドを外す。
 */
export const resolveBinding = (table: readonly Binding[], ev: InputEvent, keys: ContextKeys, find: (id: string) => CommandDecl | undefined): Resolved | undefined => {
  const removed = new Set<string>();
  for (let i = table.length - 1; i >= 0; i--) {
    const b = table[i] as Binding;
    if (!inputMatches(b.input, ev)) continue;
    if (b.command.startsWith('-')) {
      removed.add(b.command.slice(1));
      continue;
    }
    const decl = find(b.command);
    if (removed.has(b.command) || !decl || !evalWhen(b.when, keys)) continue;
    const args = { ...b.args };
    if (b.valueArg && 'value' in ev) {
      const range = decl.args.find((a) => a.name === b.valueArg)?.range;
      const from = ev.kind === 'midi' || ev.kind === 'osc' ? INPUT_RANGE[ev.kind] : undefined;
      args[b.valueArg] = range && from ? scaleToRange(ev.value, from, range) : ev.value;
    }
    return { command: b.command, args, ...(b.valueArg ? { valueArg: b.valueArg } : {}) };
  }
  return undefined;
};

// ─── 登録 ───────────────────────────────────────────────────────────────

const commands = new Map<string, Command>();

export const registerCommand = (c: Command): void => {
  commands.set(c.id, c);
};

const appKeys = new Map<string, Binding>();

/**
 * アプリのマニフェストのコマンドを `<アプリの id>.<id>` で登録する。run は、起きている葉へ届ける配送（apps.ts）を渡す。
 * 宣言に key があれば、入力欄にいない間だけ効く既定の割り当てとして持つ。
 */
export const registerAppCommands = (appId: string, decls: readonly CommandDecl[] | undefined, run?: (localId: string, args: Record<string, unknown>, ctx: never) => boolean | string | null): void => {
  for (const d of decls ?? []) {
    const id = `${appId}.${d.id}`;
    commands.set(id, { ...d, id, run: run && ((args, ctx) => run(d.id, args, ctx as never)) });
    if (d.key) appKeys.set(id, { input: { kind: 'key', key: d.key }, command: id, when: '!inputFocus' });
    else appKeys.delete(id);
  }
};

export const findCommand = (id: string): Command | undefined => commands.get(id);
export const allCommands = (): Command[] => [...commands.values()];

/** 効いたら text にコマンドが返した文字列を、効かなければ reason に呼び手へ返す理由を持つ。 */
/** noTarget は、この画面に受ける葉が無かったこと。ほかの窓の画面なら受けられることがある。 */
export type CommandOutcome = { ok: true; text?: string } | { ok: false; reason: string; noTarget?: true };

/**
 * コマンドを呼び、結果を返す。confirm のコマンドは、人間の確認（caller.confirmed）が無い人間以外の呼び手には断る。
 * run の例外は、人間以外の呼び手には理由として返す。人間の操作では投げ直し、画面のエラーとして見えるようにする。
 */
export const invokeCommand = <C>(id: string, args: Record<string, unknown>, ctx: C, caller: Caller): CommandOutcome => {
  const c = commands.get(id) as Command<C> | undefined;
  if (!c) return { ok: false, reason: `コマンド ${id} はありません。` };
  if (!c.run) return { ok: false, reason: `コマンド ${id} は、いまは呼べません。` };
  const bad = checkArgs(c.args, args);
  if (bad) return { ok: false, reason: bad };
  if (c.confirm && caller.kind !== 'human' && !caller.confirmed) return { ok: false, reason: `コマンド ${id} は人間の確認が要ります。人間に操作してもらってください。` };
  try {
    const r = c.run(args, ctx, caller);
    if (r === null) return { ok: false, reason: `コマンド ${id} を受ける窓がありません。そのアプリの窓が開いていないか、休んでいます。`, noTarget: true };
    if (r === false) return { ok: false, reason: `コマンド ${id} は効きませんでした。` };
    return typeof r === 'string' ? { ok: true, text: r } : { ok: true };
  } catch (e) {
    if (caller.kind === 'human') throw e;
    return { ok: false, reason: `コマンド ${id} が失敗しました: ${(e as Error).message}` };
  }
};

/** コマンドを呼ぶ。効いたら真。キーやメニューのように、効いたかだけを知りたい呼び手が使う。 */
export const runCommand = <C>(id: string, args: Record<string, unknown>, ctx: C, caller: Caller): boolean => invokeCommand(id, args, ctx, caller).ok;

// ─── 機器からの入力と、機器へ返す状態 ───────────────────────────────────

/** confirm のコマンドを人間以外が呼ぶとき、人間に確かめる口。許されたら真。 */
export type AskConfirm = (command: Command, args: Record<string, unknown>) => Promise<boolean>;

/**
 * 機器（MIDI・OSC）から届いた入力を割り当て表で引き、コマンドを呼ぶ。confirm のコマンドは ask で人間に確かめてから走らせる。
 * 割り当てが無い、離す動き（値 0）、確認で断られたときは undefined。
 */
export const dispatchDeviceInput = async <C>(table: readonly Binding[], ev: InputEvent, keys: ContextKeys, ctx: C, caller: Caller, ask: AskConfirm): Promise<CommandOutcome | undefined> => {
  const hit = resolveBinding(table, ev, keys, findCommand);
  if (!hit) return undefined;
  // ボタンの離す動き（値 0）で 2 度呼ばないため、値 0 を通すのは値を受ける割り当てだけにする。
  if (!hit.valueArg && 'value' in ev && ev.value === 0) return undefined;
  const c = findCommand(hit.command);
  const needsAsk = !!c?.confirm && caller.kind !== 'human';
  if (needsAsk && !(await ask(c as Command, hit.args))) return undefined;
  return invokeCommand(hit.command, hit.args, ctx, needsAsk ? { ...caller, confirmed: true } : caller);
};

/** 割り当て表の midi の入力 1 つと、いま機器へ映す状態。 */
export type LedWant = { msg: 'cc' | 'note'; number: number; channel?: number; device?: string; state?: CommandState };

/** midi の入力ごとに、その入力で呼ばれるコマンド（when と上書きを解決した後）の状態を引く。状態を持たないコマンドは消灯。 */
export const ledWants = <C>(table: readonly Binding[], keys: ContextKeys, ctx: C): LedWant[] => {
  const seen = new Set<string>();
  const out: LedWant[] = [];
  for (const b of table) {
    const i = b.input;
    if (i.kind !== 'midi') continue;
    const id = `${i.device ?? ''}|${i.msg}|${i.number}|${i.channel ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const ev: InputEvent = { kind: 'midi', msg: i.msg, number: i.number, channel: i.channel ?? 1, value: 127, ...(i.device === undefined ? {} : { device: i.device }) };
    const hit = resolveBinding(table, ev, keys, findCommand);
    const c = hit && (findCommand(hit.command) as Command<C> | undefined);
    let state: CommandState | undefined;
    try {
      state = hit && c?.state?.(hit.args, ctx);
    } catch {
      // 状態の評価が落ちても、ほかの LED は映す。
      state = undefined;
    }
    out.push({ msg: i.msg, number: i.number, ...(i.channel === undefined ? {} : { channel: i.channel }), ...(i.device === undefined ? {} : { device: i.device }), state });
  }
  return out;
};

// ─── 割り当て表 ─────────────────────────────────────────────────────────

let overrides: readonly Binding[] = [];

/** 上書きの表を受け取る口。既定の表の後ろに足し、後ろが勝つ。保存や編集は呼ぶ側が持つ。 */
export const setBindingOverrides = (list: readonly Binding[]): void => {
  overrides = list;
};

/** 既定の表、アプリが宣言した既定のキー、人の上書きの順に並べる。後ろが勝つ。 */
export const bindingTable = (defaults: readonly Binding[]): Binding[] => [...defaults, ...appKeys.values(), ...overrides];

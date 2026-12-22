// システムのコマンドと、既定の割り当て表。メニューとキーが同じコマンドを呼ぶ。
import { runLeafCommand } from './apps.ts';
import { activeWorkspace } from './layout.ts';
import { type Binding, type Command, type CommandState, type MouseButton, registerCommand } from './commands.ts';
import type { ContainerLayout, LayoutAction, LayoutDoc, SplitProps } from './types.ts';

/** コマンドが木を読み書きするための窓口。画面側が渡す。 */
export type SystemCtx = {
  doc: () => LayoutDoc;
  dispatch: (a: LayoutAction) => void;
  /** デスクトップの切り替えを押した時刻を記録する（切り替えにかかった時間を測るため）。 */
  markSwitch: () => void;
  /** 手前の葉から並べた葉の id。アプリのコマンドを、手前で選んでいる葉へ届けるのに使う。 */
  frontLeaves: () => string[];
  /** マウスの下の葉。マウスの進む・戻るは、あれば手前の葉より先にこの葉だけが受ける。 */
  pointerLeaf?: () => string | undefined;
};

/** 新しいデスクトップの名前。空いている番号で付ける。 */
export const nextDesktopName = (doc: LayoutDoc): string => {
  const used = new Set(doc.workspaces.map((w) => w.name));
  let i = doc.workspaces.length + 1;
  while (used.has(`デスクトップ ${i}`)) i++;
  return `デスクトップ ${i}`;
};

const switchTo = (ctx: SystemCtx, index: number): boolean => {
  const doc = ctx.doc();
  const ws = doc.workspaces[index];
  if (!ws || ws.id === activeWorkspace(doc).id) return false;
  ctx.markSwitch();
  ctx.dispatch({ type: 'ws/switch', id: ws.id });
  return true;
};

const activeIndex = (doc: LayoutDoc): number => doc.workspaces.findIndex((w) => w.id === activeWorkspace(doc).id);

/** 進む・戻るを、マウスの下の葉、無ければ手前の葉のアプリのコマンド `back`・`forward` へ届ける。受ける葉が無ければ null。 */
const navigate = (ctx: SystemCtx, localId: 'back' | 'forward'): boolean | string | null => {
  const under = ctx.pointerLeaf?.();
  return runLeafCommand(under ? [under] : ctx.frontLeaves(), localId, {});
};

const LAYOUTS: readonly ContainerLayout[] = ['split', 'tabs', 'grid', 'free'];

const str = (name: string) => ({ name, type: 'string' as const });
const num = (name: string) => ({ name, type: 'number' as const });
const bool = (name: string) => ({ name, type: 'boolean' as const });

/** 押せる印として、いつも白く点ける。OSC のボタンは押したままに見えないよう 0 を返す。 */
const lit = (): CommandState => ({ on: true, color: 'white', value: 0 });

const COMMANDS: Command<SystemCtx>[] = [
  { id: 'edit.undo', title: '元に戻す', args: [], run: (_a, c) => c.dispatch({ type: 'undo' }), state: lit },
  { id: 'edit.redo', title: 'やり直す', args: [], run: (_a, c) => c.dispatch({ type: 'redo' }), state: lit },
  { id: 'nav.back', title: '戻る', args: [], run: (_a, c) => navigate(c, 'back'), state: lit },
  { id: 'nav.forward', title: '進む', args: [], run: (_a, c) => navigate(c, 'forward'), state: lit },
  { id: 'desktop.next', title: '次のデスクトップ', args: [], run: (_a, c) => switchTo(c, activeIndex(c.doc()) + 1), state: lit },
  { id: 'desktop.previous', title: '前のデスクトップ', args: [], run: (_a, c) => switchTo(c, activeIndex(c.doc()) - 1), state: lit },
  {
    id: 'desktop.goto',
    title: 'デスクトップへ切り替える',
    args: [{ ...num('n'), title: '番号', range: [1, 9] }],
    // つまみ（range の変換）から小数で届くので、近い番号へ丸める。
    run: (a, c) => switchTo(c, Math.round(a.n as number) - 1),
    // 在るデスクトップだけ点け、いまのデスクトップは緑、ほかは青にする。
    state: (a, c) => {
      const current = activeIndex(c.doc()) + 1;
      const n = a.n as number | undefined;
      // つまみに割り当てたときは番号が無い。いまの番号を返す。
      if (n === undefined) return { on: true, color: 'green', value: current };
      if (!c.doc().workspaces[n - 1]) return undefined;
      return { on: true, color: current === n ? 'green' : 'blue', value: current === n ? 1 : 0 };
    },
  },
  {
    id: 'desktop.add',
    title: '新しいデスクトップ',
    args: [{ ...str('name'), optional: true }],
    run: (a, c) => {
      c.markSwitch();
      c.dispatch({ type: 'ws/add', name: (a.name as string | undefined) ?? nextDesktopName(c.doc()) });
    },
  },
  { id: 'desktop.duplicate', title: 'デスクトップを複製', args: [str('id')], run: (a, c) => c.dispatch({ type: 'ws/duplicate', id: a.id as string }) },
  { id: 'desktop.remove', title: 'デスクトップを削除', args: [str('id')], run: (a, c) => c.dispatch({ type: 'ws/remove', id: a.id as string }) },
  { id: 'window.sendToDesktop', title: 'ほかのデスクトップへ送る', args: [str('node'), str('id')], run: (a, c) => c.dispatch({ type: 'ws/send', node: a.node as string, id: a.id as string }) },
  { id: 'window.close', title: '閉じる', args: [str('node')], run: (a, c) => c.dispatch({ type: 'close', node: a.node as string }) },
  { id: 'window.maximize', title: '最大化', args: [str('parent'), str('child'), bool('on')], run: (a, c) => c.dispatch({ type: 'maximize', parent: a.parent as string, child: a.child as string, on: a.on as boolean }) },
  { id: 'window.minimize', title: '最小化', args: [str('parent'), str('child'), bool('on')], run: (a, c) => c.dispatch({ type: 'minimize', parent: a.parent as string, child: a.child as string, on: a.on as boolean }) },
  {
    id: 'window.relayout',
    title: '並べ方を替える',
    args: [str('node'), { ...str('layout'), enum: LAYOUTS }, { ...str('dir'), enum: ['row', 'column'], optional: true }],
    run: (a, c) => c.dispatch({ type: 'relayout', node: a.node as string, layout: a.layout as ContainerLayout, dir: a.dir as SplitProps['dir'] | undefined }),
  },
  { id: 'window.gridCols', title: 'グリッドの列の数', args: [str('parent'), { ...num('cols'), range: [1, 6] }], run: (a, c) => c.dispatch({ type: 'gridCols', parent: a.parent as string, cols: a.cols as number }) },
  {
    id: 'window.tile',
    title: '並べて表示',
    args: [str('parent'), { ...str('how'), enum: ['cascade', 'align'] }, num('width'), num('height')],
    run: (a, c) => c.dispatch({ type: 'tile', parent: a.parent as string, how: a.how as 'cascade' | 'align', area: { x: 0, y: 0, width: a.width as number, height: a.height as number } }),
  },
];

export const registerSystemCommands = (): void => {
  for (const c of COMMANDS) registerCommand(c as Command);
};

/** 入力欄にいる間は、文字の入力を奪わないようにどれも効かせない。 */
const NOT_TYPING = '!inputFocus';

const key = (k: string, command: string, args?: Record<string, unknown>): Binding => ({ input: { kind: 'key', key: k }, command, args, when: NOT_TYPING });

/** マウスのボタンは、入力欄にいても効かせる（Chrome と同じ）。 */
const mouse = (button: MouseButton, command: string): Binding => ({ input: { kind: 'mouse', button }, command });

/** 既定の割り当て。Windows の仮想デスクトップは Ctrl+Win+←→ だが、Win キーは OS が取るので Ctrl+Alt にする。 */
export const DEFAULT_BINDINGS: readonly Binding[] = [
  key('ctrl+z', 'edit.undo'),
  key('ctrl+shift+z', 'edit.redo'),
  key('ctrl+y', 'edit.redo'),
  key('ctrl+alt+right', 'desktop.next'),
  key('ctrl+alt+left', 'desktop.previous'),
  mouse('back', 'nav.back'),
  mouse('forward', 'nav.forward'),
  ...Array.from({ length: 9 }, (_, i) => key(`ctrl+alt+${i + 1}`, 'desktop.goto', { n: i + 1 })),
];

const pad = (number: number, command: string, args?: Record<string, unknown>, msg: 'note' | 'cc' = 'note'): Binding => ({ input: { kind: 'midi', msg, number, device: 'LPX' }, command, args });

/**
 * MIDI と OSC の既定の割り当て。Launchpad X のプログラマーモードで、下の段のパッド（ノート 11〜18）がデスクトップ 1〜8、
 * 上の段のボタン（CC 91〜94）が前後のデスクトップと元に戻す・やり直す。ほかの機器は割り当てを足して使う。
 */
export const DEFAULT_DEVICE_BINDINGS: readonly Binding[] = [
  ...Array.from({ length: 8 }, (_, i) => pad(11 + i, 'desktop.goto', { n: i + 1 })),
  pad(91, 'desktop.previous', undefined, 'cc'),
  pad(92, 'desktop.next', undefined, 'cc'),
  pad(93, 'edit.undo', undefined, 'cc'),
  pad(94, 'edit.redo', undefined, 'cc'),
  { input: { kind: 'osc', address: '/durun/desktop/next' }, command: 'desktop.next' },
  { input: { kind: 'osc', address: '/durun/desktop/previous' }, command: 'desktop.previous' },
  { input: { kind: 'osc', address: '/durun/desktop' }, command: 'desktop.goto', valueArg: 'n' },
];

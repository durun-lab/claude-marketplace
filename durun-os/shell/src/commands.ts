// シェルからコマンドを呼ぶ窓口と、キーボードの入力を割り当て表へ通す入口。
import { activeWorkspace, bindingTable, type Caller, chordOf, type ContextKeys, DEFAULT_BINDINGS, frontLeaves, resolveBinding, findCommand, runCommand, type SystemCtx } from '@durun-os/system';
import { dispatch, markSwitch, outerWin, shellState } from './ctx.ts';

const systemCtx: SystemCtx = { doc: () => shellState.doc, dispatch, markSwitch, frontLeaves: () => frontLeaves(shellState.doc) };

const HUMAN: Caller = { kind: 'human' };

/** メニューなど、人が画面から呼ぶコマンド。 */
export const run = (id: string, args: Record<string, unknown> = {}): boolean => runCommand(id, args, systemCtx, HUMAN);

const editing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

/** when 句から見える場面。 */
const contextKeys = (e: KeyboardEvent): ContextKeys => {
  const doc = shellState.doc;
  return {
    inputFocus: editing(e.target),
    outerWindow: outerWin() !== undefined,
    desktopCount: doc.workspaces.length,
    desktopIndex: doc.workspaces.findIndex((w) => w.id === activeWorkspace(doc).id) + 1,
  };
};

/** キーを割り当て表で引いてコマンドを呼ぶ。効いたら真（呼び元が既定の動きを止める）。 */
export const handleKey = (e: KeyboardEvent): boolean => {
  const hit = resolveBinding(bindingTable(DEFAULT_BINDINGS), { kind: 'key', key: chordOf(e) }, contextKeys(e), findCommand);
  return !!hit && runCommand(hit.command, hit.args, systemCtx, HUMAN);
};

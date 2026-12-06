// シェルからコマンドを呼ぶ窓口と、キーボードの入力を割り当て表へ通す入口。
import { activeWorkspace, appOf, apps, bindingTable, type Caller, chordOf, type ContextKeys, DEFAULT_BINDINGS, frontLeaves, invokeCommand, resolveBinding, findCommand, runCommand, type SystemCtx } from '@durun-os/system';
import { dispatch, markSwitch, outerWin, shellState } from './ctx.ts';

export const systemCtx: SystemCtx = { doc: () => shellState.doc, dispatch, markSwitch, frontLeaves: () => frontLeaves(shellState.doc) };

const HUMAN: Caller = { kind: 'human' };

/** メニューなど、人が画面から呼ぶコマンド。 */
export const run = (id: string, args: Record<string, unknown> = {}): boolean => runCommand(id, args, systemCtx, HUMAN);

const editing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

/** when 句から見える場面。 */
export const contextKeysFor = (target: EventTarget | null): ContextKeys => {
  const doc = shellState.doc;
  return {
    inputFocus: editing(target),
    outerWindow: outerWin() !== undefined,
    desktopCount: doc.workspaces.length,
    desktopIndex: doc.workspaces.findIndex((w) => w.id === activeWorkspace(doc).id) + 1,
  };
};

/** キーを割り当て表で引いてコマンドを呼ぶ。効いたら真（呼び元が既定の動きを止める）。 */
export const handleKey = (e: KeyboardEvent): boolean => {
  const hit = resolveBinding(bindingTable(DEFAULT_BINDINGS), { kind: 'key', key: chordOf(e) }, contextKeysFor(e.target), findCommand);
  return !!hit && runCommand(hit.command, hit.args, systemCtx, HUMAN);
};

/**
 * エージェントが MCP で呼ぶアプリのコマンドを受ける。どの窓の画面も受け、自分の葉だけへ届ける。
 * メインがホストの窓、外の窓の順に 1 つずつ渡し、受ける葉が無い（noTarget）ときだけ次へ回す。
 * アプリの一覧はどの画面も同じなので、宣言はホストの窓の画面だけがする。
 */
export const startAgentCommands = (): void => {
  window.shell.commands.onCall((c) => {
    // 受けるのはアプリのコマンドだけ。システムのコマンド（edit.undo など）は MCP から呼ばせない。
    if (!appOf(c.command.split('.')[0] ?? '')) return { ok: false, reason: `コマンド ${c.command} はありません。` };
    return invokeCommand(c.command, c.args, systemCtx, { kind: 'agent', id: c.sessionId });
  });
  if (outerWin() === undefined) window.shell.commands.declare(apps().map((a) => ({ id: a.manifest.id, title: a.manifest.title, commands: a.manifest.commands })));
};

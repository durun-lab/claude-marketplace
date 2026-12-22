// シェルからコマンドを呼ぶ窓口と、キーボードの入力を割り当て表へ通す入口。
import { activeWorkspace, appOf, apps, type Caller, chordOf, type ContextKeys, currentBindings, frontLeaves, invokeCommand, offerInput, offerKey, resolveBinding, findCommand, runCommand, type MouseButton, type SystemCtx } from '@durun-os/system';
import { dispatch, markSwitch, outerWin, shellState } from './ctx.ts';

/** マウスの進む・戻るを処理している間だけ、マウスの下の葉を持つ。 */
let pointer: string | undefined;

export const systemCtx: SystemCtx = { doc: () => shellState.doc, dispatch, markSwitch, frontLeaves: () => frontLeaves(shellState.doc), pointerLeaf: () => pointer };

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
  const chord = chordOf(e);
  if (offerKey(chord)) return true;
  const hit = resolveBinding(currentBindings(), { kind: 'key', key: chord }, contextKeysFor(e.target), findCommand);
  return !!hit && runCommand(hit.command, hit.args, systemCtx, HUMAN);
};

/** Windows は app-command とページへのボタンの両方が届くことがあるので、この間隔に同じボタンが続いたら 1 回とみなす。 */
const MOUSE_DEDUPE_MS = 250;
let lastMouse = { button: '', at: 0 };

/** マウスの進む・戻るを割り当て表で引いてコマンドを呼ぶ。leafId は押した場所の葉（無ければ手前の葉）。 */
export const handleMouse = (button: MouseButton, leafId: string | undefined, target: EventTarget | null = null): boolean => {
  const now = Date.now();
  const dup = lastMouse.button === button && now - lastMouse.at < MOUSE_DEDUPE_MS;
  lastMouse = { button, at: now };
  if (dup || offerInput({ kind: 'mouse', button })) return true;
  const hit = resolveBinding(currentBindings(), { kind: 'mouse', button }, contextKeysFor(target), findCommand);
  if (!hit) return false;
  pointer = leafId;
  try {
    return runCommand(hit.command, hit.args, systemCtx, HUMAN);
  } finally {
    pointer = undefined;
  }
};

/** ボタン 4・5 の mouseup（button 3・4）と、ホストが拾ったボタンを受ける。 */
export const startMouseNav = (): void => {
  const buttonOf = (n: number): MouseButton | undefined => (n === 3 ? 'back' : n === 4 ? 'forward' : undefined);
  window.addEventListener('mouseup', (e) => {
    const button = buttonOf(e.button);
    if (!button) return;
    const leaf = (e.target as Element | null)?.closest?.('[data-drop="leaf"]')?.getAttribute('data-node') ?? undefined;
    if (handleMouse(button, leaf, e.target)) e.preventDefault();
  });
  window.shell.onMouseButton((button, paneId) => void handleMouse(button, paneId));
};

/**
 * エージェントが MCP で呼ぶアプリのコマンドと、外へ出した窓では、ホストの窓に受ける葉が無かった機器の入力を受ける。どの窓の画面も受け、自分の葉だけへ届ける。
 * メインがホストの窓、外の窓の順に 1 つずつ渡し、受ける葉が無い（noTarget）ときだけ次へ回す。
 * アプリの一覧はどの画面も同じなので、宣言はホストの窓の画面だけがする。
 */
export const startAgentCommands = (): void => {
  window.shell.commands.onCall((c) => {
    if (c.device) return invokeCommand(c.command, c.args, systemCtx, { kind: 'device', ...c.device });
    // エージェントから受けるのはアプリのコマンドだけ。システムのコマンド（edit.undo など）は MCP から呼ばせない。
    if (!appOf(c.command.split('.')[0] ?? '')) return { ok: false, reason: `コマンド ${c.command} はありません。` };
    return invokeCommand(c.command, c.args, systemCtx, { kind: 'agent', id: c.sessionId });
  });
  if (outerWin() === undefined) window.shell.commands.declare(apps().map((a) => ({ id: a.manifest.id, title: a.manifest.title, commands: a.manifest.commands })));
};

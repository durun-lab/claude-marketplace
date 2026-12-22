// アプリのコマンドが、割り当て表（キー）から手前で選んでいる起きた葉へ届くこと。DOM は置き場が使う操作だけの偽物で足りる。
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AppManifest, AppModule, Intent } from '@durun-os/sdk';
import type { Boot, LayoutDoc } from '../src/types.ts';

class FakeEl {
  className = '';
  inert = false;
  parentElement: FakeEl | undefined;
  children: FakeEl[] = [];
  textContent = '';
  get isConnected(): boolean {
    return this === body || (this.parentElement?.isConnected ?? false);
  }
  setAttribute(): void {}
  append(...nodes: FakeEl[]): void {
    for (const n of nodes) {
      n.remove();
      n.parentElement = this;
      this.children.push(n);
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = undefined;
  }
}
const body = new FakeEl();
const g = globalThis as Record<string, unknown>;
g.document = { createElement: () => new FakeEl(), body };
g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
g.window = {
  shell: {
    saveState: () => undefined,
    reportLeaves: () => undefined,
    bus: { awake: () => undefined, read: async () => undefined, emit: async () => undefined, onMessage: () => undefined },
    pane: { suspend: async () => true, resume: () => undefined, freeze: async () => '', hello: () => undefined },
  },
};

const sys = await import('../src/apps.ts');
const { bindingTable, chordOf, findCommand, invokeCommand, registerCommand, resolveBinding, runCommand } = await import('../src/commands.ts');
const { DEFAULT_BINDINGS, registerSystemCommands } = await import('../src/systemCommands.ts');
const { frontLeaves } = await import('../src/layout.ts');
registerSystemCommands();

const calls: string[] = [];
let answer: boolean | string | void = undefined;
const manifest: AppManifest = {
  id: 'memo',
  title: 'memo',
  icon: '',
  capabilities: ['storage'],
  stateVersion: 1,
  defaultSize: [100, 100],
  commands: [{ id: 'focus-input', title: '入力欄へ移る', args: [], key: 'ctrl+alt+n' }],
};
// 葉ごとに、自分の id を記録するアプリ。
sys.registerApp({
  manifest,
  mount: (_el: unknown, ctx: { leafId: string }) => ({ suspend: () => undefined, commands: { 'focus-input': () => (calls.push(ctx.leafId), answer) } }),
} as unknown as AppModule);

const boot = (): Boot => ({ doc: { version: 2, windows: [], workspaces: [], nodes: {} }, states: {}, serverBase: '', legacyBase: '', startedAt: 0, settings: { version: 2, values: {} }, bindings: [] });
const intent: Intent = { action: 'view', type: 'memo' };
const slot = (): HTMLElement => {
  const s = new FakeEl();
  body.append(s);
  return s as unknown as HTMLElement;
};
const open = (leafId: string): HTMLElement => {
  const s = slot();
  sys.showLeaf(s, leafId, 'memo', intent, boot(), () => undefined);
  return s;
};

/** 自由配置の根に葉 a・b・c を order の順（奥から手前）で並べた木。 */
const docWith = (order: string[], extra: Partial<{ minimized: string[]; maximized: string }> = {}): LayoutDoc => ({
  version: 2,
  windows: [{ bounds: { x: 0, y: 0, width: 800, height: 600 }, workspace: 'w' }],
  workspaces: [{ id: 'w', name: 'デスクトップ 1', rootId: 'root' }],
  nodes: {
    root: { id: 'root', kind: 'container', layout: 'free', props: { rects: {}, order, ...extra }, children: ['a', 'b', 'c'] },
    a: { id: 'a', kind: 'leaf', app: 'memo', intent },
    b: { id: 'b', kind: 'leaf', app: 'memo', intent },
    c: { id: 'c', kind: 'leaf', app: 'memo', intent },
  },
});

/** シェルの handleKey と同じ道筋（割り当て表 → コマンド）を、合成のキーイベントで通す。 */
const press = (doc: LayoutDoc, init: { key: string; ctrlKey?: boolean; altKey?: boolean }, inputFocus = false): boolean => {
  const e = { key: init.key, ctrlKey: init.ctrlKey ?? false, altKey: init.altKey ?? false, shiftKey: false, metaKey: false };
  const hit = resolveBinding(bindingTable(DEFAULT_BINDINGS), { kind: 'key', key: chordOf(e) }, { inputFocus }, findCommand);
  const ctx = { doc: () => doc, dispatch: () => undefined, markSwitch: () => undefined, frontLeaves: () => frontLeaves(doc) };
  return !!hit && runCommand(hit.command, hit.args, ctx, { kind: 'human' });
};
const CTRL_ALT_N = { key: 'n', ctrlKey: true, altKey: true };

beforeEach(() => {
  sys.pruneLeaves([]);
  calls.length = 0;
  answer = undefined;
});

test('宣言の key が割り当て表に入り、キーで葉のコマンドが呼ばれる', () => {
  open('a');
  assert.equal(press(docWith(['a', 'b', 'c']), CTRL_ALT_N), true);
  assert.deepEqual(calls, ['a']);
});

test('同じアプリの葉が複数あるときは、手前の窓で選んでいる葉が受ける', () => {
  for (const id of ['a', 'b', 'c']) open(id);
  press(docWith(['a', 'b', 'c']), CTRL_ALT_N);
  press(docWith(['c', 'a', 'b']), CTRL_ALT_N);
  assert.deepEqual(calls, ['c', 'b']);
});

test('最小化した窓は飛ばし、最大化した窓があればそれが受ける', () => {
  for (const id of ['a', 'b', 'c']) open(id);
  press(docWith(['a', 'b', 'c'], { minimized: ['c'] }), CTRL_ALT_N);
  press(docWith(['a', 'b', 'c'], { maximized: 'a' }), CTRL_ALT_N);
  assert.deepEqual(calls, ['b', 'a']);
});

test('手前の葉が休んでいれば、起きている別の葉が受ける', () => {
  const sb = open('b');
  open('a');
  sys.hideLeaf(sb, 'b');
  press(docWith(['a', 'b']), CTRL_ALT_N);
  assert.deepEqual(calls, ['a']);
});

test('起きている葉がなければ効かず、キーは OS へ返る', () => {
  const sa = open('a');
  sys.hideLeaf(sa, 'a');
  assert.equal(press(docWith(['a']), CTRL_ALT_N), false);
  assert.deepEqual(calls, []);
});

test('入力欄にいる間はキーで呼ばない', () => {
  open('a');
  assert.equal(press(docWith(['a']), CTRL_ALT_N, true), false);
  assert.deepEqual(calls, []);
});

test('コマンドが false を返したら、効かなかったものとして返す', () => {
  open('a');
  answer = false;
  assert.equal(press(docWith(['a']), CTRL_ALT_N), false);
  assert.deepEqual(calls, ['a']);
});

const AGENT = { kind: 'agent', id: 's1' } as const;
const ctxOf = (doc: LayoutDoc) => ({ doc: () => doc, dispatch: () => undefined, markSwitch: () => undefined, frontLeaves: () => frontLeaves(doc) });

test('エージェントの呼び出しには、アプリが返した文字列を結果として返す', () => {
  open('a');
  answer = 'メモ 3 件';
  assert.deepEqual(invokeCommand('memo.focus-input', {}, ctxOf(docWith(['a'])), AGENT), { ok: true, text: 'メモ 3 件' });
});

test('起きている葉がなければ、エージェントには理由を返す', () => {
  const sa = open('a');
  sys.hideLeaf(sa, 'a');
  const r = invokeCommand('memo.focus-input', {}, ctxOf(docWith(['a'])), AGENT);
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /休んでいます/);
  assert.equal(r.ok ? undefined : r.noTarget, true);
});

test('confirm のコマンドは、人間には効き、エージェントには断る', () => {
  let ran = 0;
  registerCommand({ id: 'test.wipe', title: '消す', args: [], confirm: true, run: () => void ran++ });
  assert.equal(invokeCommand('test.wipe', {}, undefined, AGENT).ok, false);
  assert.equal(invokeCommand('test.wipe', {}, undefined, { kind: 'human' }).ok, true);
  assert.equal(ran, 1);
});

test('引数が合わなければ理由を返し、例外はエージェントには理由に、人間には投げ直す', () => {
  registerCommand({ id: 'test.need', title: '要る', args: [{ name: 'n', type: 'number' }], run: () => true });
  assert.deepEqual(invokeCommand('test.need', {}, undefined, AGENT), { ok: false, reason: 'n が要ります' });
  registerCommand({ id: 'test.boom', title: '落ちる', args: [], run: () => { throw new Error('boom'); } });
  assert.match(String((invokeCommand('test.boom', {}, undefined, AGENT) as { reason: string }).reason), /boom/);
  assert.throws(() => invokeCommand('test.boom', {}, undefined, { kind: 'human' }), /boom/);
});

// ─── マウスの進む・戻る ──────────────────────────────────────────────────

// 履歴を持つアプリ。back・forward を受けた葉の id を記録する。
const pagerManifest: AppManifest = {
  id: 'pager',
  title: 'pager',
  icon: '',
  capabilities: ['storage'],
  stateVersion: 1,
  defaultSize: [100, 100],
  commands: [
    { id: 'back', title: '戻る', args: [] },
    { id: 'forward', title: '進む', args: [] },
  ],
};
sys.registerApp({
  manifest: pagerManifest,
  mount: (_el: unknown, ctx: { leafId: string }) => ({ suspend: () => undefined, commands: { back: () => (calls.push(`back:${ctx.leafId}`), true), forward: () => (calls.push(`forward:${ctx.leafId}`), true) } }),
} as unknown as AppModule);

const openPager = (leafId: string): HTMLElement => {
  const s = slot();
  sys.showLeaf(s, leafId, 'pager', { action: 'view', type: 'pager' }, boot(), () => undefined);
  return s;
};

/** シェルの handleMouse と同じ道筋（割り当て表 → コマンド）。pointer はマウスの下の葉。 */
const mouse = (doc: LayoutDoc, button: 'back' | 'forward', pointer?: string): boolean => {
  const hit = resolveBinding(bindingTable(DEFAULT_BINDINGS), { kind: 'mouse', button }, { inputFocus: true }, findCommand);
  const ctx = { doc: () => doc, dispatch: () => undefined, markSwitch: () => undefined, frontLeaves: () => frontLeaves(doc), pointerLeaf: () => pointer };
  return !!hit && runCommand(hit.command, hit.args, ctx, { kind: 'human' });
};

test('マウスの戻る・進むは、入力欄にいても手前の葉のアプリの back・forward へ届く', () => {
  openPager('a');
  assert.equal(mouse(docWith(['a']), 'back'), true);
  assert.equal(mouse(docWith(['a']), 'forward'), true);
  assert.deepEqual(calls, ['back:a', 'forward:a']);
});

test('マウスの下に葉があれば、手前の葉でなくその葉が受ける', () => {
  openPager('a');
  openPager('b');
  mouse(docWith(['a', 'b', 'c']), 'back', 'a');
  assert.deepEqual(calls, ['back:a']);
});

test('マウスの下の葉が back を持たなければ、手前のページャーへ回さず何もしない', () => {
  openPager('a');
  open('b');
  assert.equal(mouse(docWith(['a', 'b']), 'back', 'b'), false);
  assert.deepEqual(calls, []);
});

test('手前の葉が back を持たなければ、手前から数えて back を持つ葉が受ける', () => {
  openPager('a');
  open('b');
  assert.equal(mouse(docWith(['a', 'b']), 'back'), true);
  assert.deepEqual(calls, ['back:a']);
});

test('受ける葉が無ければ何もせず、エージェントの呼び出しには noTarget を返す', () => {
  open('a');
  assert.equal(mouse(docWith(['a']), 'forward'), false);
  const r = invokeCommand('nav.forward', {}, ctxOf(docWith(['a'])), AGENT);
  assert.equal(r.ok ? undefined : r.noTarget, true);
});

test('既定の割り当ては mouse の back・forward で、割り当て表の上書きで外せる', () => {
  const find = (button: 'back' | 'forward', table = bindingTable(DEFAULT_BINDINGS)) => resolveBinding(table, { kind: 'mouse', button }, {}, findCommand)?.command;
  assert.equal(find('back'), 'nav.back');
  assert.equal(find('forward'), 'nav.forward');
  assert.equal(find('back', [...DEFAULT_BINDINGS, { input: { kind: 'mouse', button: 'back' }, command: '-nav.back' }]), undefined);
});

test('コマンドの状態は、コマンドが届く葉が返す。葉が替わるか、アプリが知らせると引き直せる', () => {
  const on = new Map([['a', true], ['b', false]]);
  let ping: (() => void) | undefined;
  sys.registerApp({
    manifest: { ...manifest, id: 'lamp', commands: [{ id: 'toggle', title: '切り替え', args: [] }, { id: 'plain', title: '状態なし', args: [] }] },
    mount: (_el: unknown, ctx: { leafId: string; statesChanged: () => void }) => {
      ping = ctx.statesChanged;
      return { suspend: () => undefined, commands: { toggle: () => true, plain: () => true }, states: { toggle: () => ({ on: on.get(ctx.leafId) ?? false, color: 'red' }) } };
    },
  } as unknown as AppModule);
  let changed = 0;
  sys.onCommandStates(() => changed++);
  const show = (leafId: string): HTMLElement => {
    const s = slot();
    sys.showLeaf(s, leafId, 'lamp', intent, boot(), () => undefined);
    return s;
  };
  const stateOf = (id: string, order: string[]) => findCommand(id)?.state?.({}, { frontLeaves: () => order });
  assert.equal(stateOf('lamp.toggle', []), undefined);
  show('a');
  const b = show('b');
  assert.ok(changed > 0, '葉が起きると知らせが来る');
  assert.deepEqual(stateOf('lamp.toggle', ['b', 'a']), { on: false, color: 'red' });
  assert.equal(stateOf('lamp.plain', ['b', 'a']), undefined);
  const before = changed;
  sys.hideLeaf(b, 'b');
  assert.ok(changed > before);
  assert.deepEqual(stateOf('lamp.toggle', ['b', 'a']), { on: true, color: 'red' });
  const quiet = changed;
  ping?.();
  assert.equal(changed, quiet + 1);
});

test('外の窓の葉の状態は、この画面に受ける葉が無いときだけ使う。外の窓は自分の葉が受けるものだけを知らせる', () => {
  const manifestOf = { ...manifest, id: 'desk-lamp', commands: [{ id: 'toggle', title: '切り替え', args: [{ name: 'n', type: 'number' as const }] }] };
  sys.registerApp({ manifest: manifestOf, mount: () => ({ suspend: () => undefined, commands: { toggle: () => true }, states: { toggle: (a: { n: number }) => ({ on: a.n === 1 }) } }) } as unknown as AppModule);
  const pad = (number: number, n: number) => ({ input: { kind: 'midi' as const, msg: 'note' as const, number }, command: 'desk-lamp.toggle', args: { n } });
  const table = [pad(1, 1), pad(2, 2), { input: { kind: 'key' as const, key: 'k' }, command: 'desk-lamp.toggle', args: { n: 3 } }, { input: { kind: 'osc' as const, address: '/x' }, command: 'desktop.next' }];
  const read = (n: number) => findCommand('desk-lamp.toggle')?.state?.({ n }, { frontLeaves: () => [] });
  assert.deepEqual(sys.ownAppStates(table, []), []);
  const s = slot();
  sys.showLeaf(s, 'o', 'desk-lamp', intent, boot(), () => undefined);
  const rows = sys.ownAppStates(table, []);
  assert.deepEqual(rows.map((r) => r.state), [{ on: true }, { on: false }]);
  sys.setOuterStates(rows.map((r) => ({ ...r, state: { on: true, color: 'red' } })));
  assert.deepEqual(read(2), { on: false }, '自分の葉が先');
  sys.pruneLeaves([]);
  assert.deepEqual(read(2), { on: true, color: 'red' });
  sys.setOuterStates([]);
  assert.equal(read(2), undefined);
});

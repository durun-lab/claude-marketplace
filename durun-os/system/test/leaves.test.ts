// 葉の休み方とエラー境界。DOM は最小の偽物で足りる（置き場が使う操作だけ）。時計は差し替える。
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AppContext, AppManifest, AppModule, Intent } from '@durun-os/sdk';
import { createLifecycle } from '../src/lifecycle.ts';
import type { Boot, LeafCounts } from '../src/types.ts';

class FakeEl {
  className = '';
  inert = false;
  style: Record<string, string> = {};
  onclick?: () => void;
  type = '';
  parentElement: FakeEl | undefined;
  children: FakeEl[] = [];
  #text = '';
  get textContent(): string {
    return this.#text;
  }
  set textContent(v: string) {
    for (const c of this.children) c.parentElement = undefined;
    this.children = [];
    this.#text = v;
  }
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
  find(pred: (e: FakeEl) => boolean): FakeEl | undefined {
    if (pred(this)) return this;
    for (const c of this.children) {
      const f = c.find(pred);
      if (f) return f;
    }
    return undefined;
  }
}
const body = new FakeEl();

const reports: LeafCounts[] = [];
const awakeReports: string[][] = [];
const saved: Record<string, unknown> = {};
const paneCalls: string[] = [];
let paneRefuses = false;
const g = globalThis as Record<string, unknown>;
g.document = { createElement: () => new FakeEl(), body };
g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
g.window = {
  shell: {
    saveState: (leafId: string, _v: number, value: unknown) => void (saved[leafId] = value),
    devices: { learn: () => undefined },
    reportLeaves: (c: LeafCounts) => void reports.push(c),
    bus: { awake: (apps: string[]) => void awakeReports.push(apps), read: async () => undefined, emit: async () => undefined, onMessage: () => undefined },
    pane: {
      suspend: async (id: string) => {
        paneCalls.push(`suspend ${id}`);
        return !paneRefuses;
      },
      resume: (id: string, url: string) => void paneCalls.push(`resume ${id} ${url}`),
      freeze: async () => '',
      hello: () => undefined,
    },
  },
};

const sys = await import('../src/apps.ts');

const MIN = 60_000;
let t = 0;
const log: string[] = [];
const manifest = (id: string, extra: Partial<AppManifest> = {}): AppManifest => ({ id, title: id, icon: '', capabilities: ['storage'], stateVersion: 1, defaultSize: [100, 100], ...extra });
type Counter = { n: number };
let lastCtx: AppContext<AppManifest, Counter> | undefined;

/** suspend() で { n } を返し、mount の状態を log に残すアプリ。 */
const counterApp = (id: string, extra: Partial<AppManifest> = {}): AppModule<AppManifest, Counter> => ({
  manifest: manifest(id, extra),
  mount: (_el, ctx) => {
    lastCtx = ctx;
    log.push(`mount ${id} state=${JSON.stringify(ctx.state)}`);
    return { suspend: () => ({ n: 7 }), dispose: () => void log.push(`dispose ${id}`) };
  },
});

const boot = (): Boot => ({ doc: { version: 2, windows: [], workspaces: [], nodes: {} }, states: {}, serverBase: '', legacyBase: '', startedAt: 0, settings: { version: 2, values: {} }, bindings: [] });
const intent: Intent = { action: 'view', type: 'x' };
const noop = (): void => undefined;
const slot = (): HTMLElement => {
  const s = new FakeEl();
  body.append(s);
  return s as unknown as HTMLElement;
};
const show = (s: HTMLElement, id: string, app: string, b: Boot): void => sys.showLeaf(s, id, app, intent, b, noop);

sys.registerApp(counterApp('counter') as unknown as AppModule);
sys.registerApp(counterApp('term', { keepAlive: true }) as unknown as AppModule);
sys.registerApp(counterApp('pane', { capabilities: ['storage', 'browserPane'] }) as unknown as AppModule);
let bombs = 0;
sys.registerApp({
  manifest: manifest('bomb'),
  mount: (_el: unknown, ctx: AppContext<AppManifest, Counter>) => {
    if (bombs > 0) {
      bombs--;
      throw new Error('描画で落ちた');
    }
    log.push(`mount bomb state=${JSON.stringify(ctx.state)}`);
    lastCtx = ctx;
    return { suspend: () => ({ n: 1 }) };
  },
} as unknown as AppModule);

beforeEach(() => {
  sys.pruneLeaves([]);
  t = 0;
  log.length = 0;
  paneCalls.length = 0;
  paneRefuses = false;
  reports.length = 0;
  sys.configureLeaves({ now: () => t, suspendAfterMs: 5 * MIN });
});

test('起きている葉を持つアプリだけをバスへ知らせる。同じアプリの葉が 1 枚でも見えていれば起きている', () => {
  const b = boot();
  const s1 = slot();
  const s2 = slot();
  show(s1, 'a', 'counter', b);
  show(s2, 'b', 'counter', b);
  sys.hideLeaf(s1, 'a');
  assert.deepEqual(awakeReports.at(-1), ['counter']);
  sys.hideLeaf(s2, 'b');
  assert.deepEqual(awakeReports.at(-1), []);
  show(s1, 'a', 'counter', b);
  assert.deepEqual(awakeReports.at(-1), ['counter']);
});

test('裏に回って待ち時間がたつと suspended に落ち、起きるまで dispose される', async () => {
  const b = boot();
  const s = slot();
  show(s, 'a', 'counter', b);
  assert.equal(sys.isLeafAwake('a'), true);
  sys.hideLeaf(s, 'a');
  assert.equal(sys.isLeafAwake('a'), false, 'hidden は起きていない');
  t = 5 * MIN - 1;
  assert.deepEqual(await sys.sweepLeaves(), []);
  assert.equal(sys.leafCounts().hidden, 1);
  t = 5 * MIN;
  assert.deepEqual(await sys.sweepLeaves(), ['a']);
  assert.deepEqual(sys.leafCounts(), { active: 0, hidden: 0, suspended: 1, failed: 0 });
  assert.ok(log.includes('dispose counter'));
});

test('keepAlive を宣言したアプリは落ちない', async () => {
  const s = slot();
  show(s, 'term1', 'term', boot());
  sys.hideLeaf(s, 'term1');
  t = 60 * MIN;
  assert.deepEqual(await sys.sweepLeaves(), []);
  assert.equal(sys.leafCounts().hidden, 1);
});

test('戻ると、dispose のときの保存値で mount し直す', async () => {
  const b = boot();
  const s = slot();
  show(s, 'a', 'counter', b);
  sys.hideLeaf(s, 'a');
  t = 5 * MIN;
  await sys.sweepLeaves();
  assert.deepEqual(saved.a, { n: 7 });
  assert.deepEqual(b.states.a, { version: 1, value: { n: 7 } });
  show(slot(), 'a', 'counter', b);
  assert.equal(log.filter((l) => l.startsWith('mount counter')).length, 2);
  assert.equal(log.at(-1), 'mount counter state={"n":7}');
  assert.equal(sys.isLeafAwake('a'), true);
});

test('hidden の間は onVisible(false) を配り、戻ると true を配る。組み替えの hide と show では配らない', async () => {
  const b = boot();
  const s1 = slot();
  const s2 = slot();
  show(s1, 'a', 'counter', b);
  const seen: boolean[] = [];
  lastCtx?.onVisible((v) => seen.push(v));
  sys.hideLeaf(s1, 'a');
  show(s2, 'a', 'counter', b);
  await Promise.resolve();
  assert.deepEqual(seen, [], '同じ tick で戻れば揺れを渡さない');
  sys.hideLeaf(s2, 'a');
  await Promise.resolve();
  assert.deepEqual(seen, [false]);
  show(s1, 'a', 'counter', b);
  assert.deepEqual(seen, [false, true]);
});

test('ブラウザペインはビューを閉じて落とす。ホストが断ったら落とさず、見える側へ戻れば開き直す', async () => {
  const b = boot();
  const s = slot();
  show(s, 'p', 'pane', b);
  sys.hideLeaf(s, 'p');
  t = 5 * MIN;
  paneRefuses = true;
  assert.deepEqual(await sys.sweepLeaves(), [], '貸しているペインは落とさない');
  assert.equal(sys.leafCounts().hidden, 1);
  paneRefuses = false;
  assert.deepEqual(await sys.sweepLeaves(), ['p']);
  assert.deepEqual(paneCalls.filter((c) => c.startsWith('suspend')), ['suspend p', 'suspend p']);
  show(slot(), 'p', 'pane', b);
  assert.ok(paneCalls.at(-1)?.startsWith('resume p'), '開き直すときにビューを作り直させる');
});

test('貸している間は待ち時間を数え直し、返したところから待つ（状態機械）', () => {
  let now = 0;
  let pinned = true;
  const life = createLifecycle({ now: () => now, suspendAfterMs: 10, keepAlive: () => false, pinned: () => pinned });
  life.track('x', 'pane');
  life.hide('x');
  now = 100;
  assert.deepEqual(life.due(), []);
  pinned = false;
  now = 105;
  assert.deepEqual(life.due(), []);
  now = 110;
  assert.deepEqual(life.due(), ['x']);
});

test('mount で落ちたら、その葉だけが「再読み込み」になり、押すと保存値で開き直す', async () => {
  const b = boot();
  b.states.bad = { version: 1, value: { n: 3 } };
  const s = slot();
  show(s, 'good', 'counter', b);
  bombs = 1;
  show(s, 'bad', 'bomb', b);
  await Promise.resolve();
  assert.equal(sys.leafCounts().failed, 1);
  assert.equal(sys.isLeafAwake('bad'), false);
  assert.equal(sys.isLeafAwake('good'), true, '隣の葉は巻き込まない');
  const button = body.find((e) => e.type === 'button');
  assert.ok(button?.onclick, '再読み込みのボタンがある');
  button.onclick();
  assert.equal(log.at(-1), 'mount bomb state={"n":3}');
  assert.equal(sys.leafCounts().failed, 0);
});

test('2 回続けて落ちたら、次の再読み込みは保存値を捨てて初期状態で開く', async () => {
  const b = boot();
  b.states.bad = { version: 1, value: { n: 3 } };
  const s = slot();
  bombs = 2;
  show(s, 'bad', 'bomb', b);
  await Promise.resolve();
  (body.find((e) => e.type === 'button') as FakeEl).onclick?.();
  await Promise.resolve();
  assert.equal(sys.leafCounts().failed, 1, '1 回目の再読み込みも落ちた');
  (body.find((e) => e.type === 'button') as FakeEl).onclick?.();
  assert.equal(log.at(-1), 'mount bomb state=undefined');
});

test('ctx.fail で描画後の例外を渡しても、その葉だけが止まる', async () => {
  const b = boot();
  const s = slot();
  show(s, 'a', 'counter', b);
  show(s, 'c', 'counter', b);
  lastCtx?.fail(new Error('boom'));
  await Promise.resolve();
  assert.equal(sys.leafCounts().failed, 1);
  assert.equal(sys.leafCounts().active, 1);
  assert.ok(reports.at(-1)?.failed === 1, 'Metrics に内訳が届く');
});

// ─── 開発中の差し替え ───────────────────────────────────────────────────

/** 版ごとに suspend・dispose・mount を log に残す。保存値は版の 10 倍。 */
const hotApp = (v: number, extra: Partial<AppManifest> = {}): AppModule =>
  ({
    manifest: manifest('hot', extra),
    mount: (_el: unknown, ctx: AppContext<AppManifest, Counter>) => {
      log.push(`mount hot@${v} state=${JSON.stringify(ctx.state)}`);
      return { suspend: () => (log.push(`suspend hot@${v}`), { n: v * 10 }), dispose: () => void log.push(`dispose hot@${v}`) };
    },
  }) as unknown as AppModule;

test('差し替えは、古い版の suspend → 保存値 → dispose → 新しい版の mount の順で、保存値を ctx.state で渡す', () => {
  sys.registerApp(hotApp(1));
  const b = boot();
  show(slot(), 'h', 'hot', b);
  log.length = 0;
  const r = sys.replaceApp(hotApp(2));
  assert.deepEqual(log, ['suspend hot@1', 'dispose hot@1', 'mount hot@2 state={"n":10}']);
  assert.deepEqual(r, { remounted: ['h'], suspended: [] });
  assert.deepEqual(b.states.h, { version: 1, value: { n: 10 } });
  assert.equal(sys.isLeafAwake('h'), true, '葉の id は変わらず起きたまま');
});

test('差し替えで、別のアプリの葉には触らない', () => {
  sys.registerApp(hotApp(1));
  const b = boot();
  show(slot(), 'h', 'hot', b);
  show(slot(), 'c', 'counter', b);
  log.length = 0;
  sys.replaceApp(hotApp(2));
  assert.ok(!log.some((l) => l.includes('counter')));
});

test('差し替えで、hidden の葉は古い版を止めて suspended にし、起こさない。見えたら新しい版で開く', () => {
  sys.registerApp(hotApp(1));
  const b = boot();
  const s = slot();
  show(s, 'h', 'hot', b);
  sys.hideLeaf(s, 'h');
  log.length = 0;
  const r = sys.replaceApp(hotApp(2));
  assert.deepEqual(log, ['suspend hot@1', 'dispose hot@1'], '新しい版は mount しない');
  assert.deepEqual(r, { remounted: [], suspended: ['h'] });
  assert.deepEqual(sys.leafCounts(), { active: 0, hidden: 0, suspended: 1, failed: 0 });
  assert.equal(sys.isLeafAwake('h'), false);
  show(slot(), 'h', 'hot', b);
  assert.equal(log.at(-1), 'mount hot@2 state={"n":10}');
});

test('差し替えで、suspended の葉は何もせず、見えたときに新しい版で開く', async () => {
  sys.registerApp(hotApp(1));
  const b = boot();
  const s = slot();
  show(s, 'h', 'hot', b);
  sys.hideLeaf(s, 'h');
  t = 5 * MIN;
  await sys.sweepLeaves();
  log.length = 0;
  const r = sys.replaceApp(hotApp(2));
  assert.deepEqual(log, []);
  assert.deepEqual(r, { remounted: [], suspended: [] });
  show(slot(), 'h', 'hot', b);
  assert.deepEqual(log, ['mount hot@2 state={"n":10}']);
});

test('差し替えで、落ちて表示されている葉は、直した版で立ち上げ直す', async () => {
  sys.registerApp({
    manifest: manifest('fixme'),
    mount: () => {
      throw new Error('壊れた版');
    },
  } as unknown as AppModule);
  show(slot(), 'f', 'fixme', boot());
  await Promise.resolve();
  assert.equal(sys.leafCounts().failed, 1);
  const r = sys.replaceApp({ manifest: manifest('fixme'), mount: () => ({ suspend: () => ({ n: 0 }) }) } as unknown as AppModule);
  assert.deepEqual(r.remounted, ['f']);
  assert.deepEqual(sys.leafCounts(), { active: 1, hidden: 0, suspended: 0, failed: 0 });
});

test('flushLeaves は起きている葉と hidden の葉の保存値を書き、suspended にする', () => {
  sys.registerApp(hotApp(1));
  const b = boot();
  const s = slot();
  show(s, 'h', 'hot', b);
  show(slot(), 'h2', 'hot', b);
  sys.hideLeaf(s, 'h');
  log.length = 0;
  sys.flushLeaves();
  assert.deepEqual(log, ['suspend hot@1', 'dispose hot@1', 'suspend hot@1', 'dispose hot@1']);
  assert.deepEqual(sys.leafCounts(), { active: 0, hidden: 0, suspended: 2, failed: 0 });
});

type Built = { id: string; version: string; css: boolean };
const built = (id: string, version: string): Built => ({ id, version, css: false });
const hotModules: Record<string, AppModule> = {};
const devDeps = {
  importModule: async (url: string) => ({ hotApp: hotModules[new URL(url, 'http://x').searchParams.get('v') ?? ''], other: 1 }),
  applyStyle: () => undefined,
};
const devStub = () => {
  let fire: ((a: Built) => void) | undefined;
  let recycled = 0;
  const api = { info: async () => undefined, onAppBuilt: (fn: (a: Built) => void) => void (fire = fn), recycle: () => void recycled++ };
  return { api, build: (a: Built) => fire?.(a), recycled: () => recycled };
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test('通知を受けると新しい版を import して差し替える。回数が目安に達したら、保存値を書いて画面を作り直す', async () => {
  const dr = await import('../src/devReload.ts');
  sys.registerApp(hotApp(1));
  show(slot(), 'h', 'hot', boot());
  hotModules['2'] = hotApp(2);
  hotModules['3'] = hotApp(3);
  const stub = devStub();
  dr.startDevReload(stub.api as never, { apps: [], reloadLimit: 2 }, devDeps);
  log.length = 0;
  stub.build(built('hot', '2'));
  await settle();
  assert.deepEqual(log, ['suspend hot@1', 'dispose hot@1', 'mount hot@2 state={"n":10}']);
  assert.equal(stub.recycled(), 0);
  stub.build(built('hot', '3'));
  await settle();
  assert.deepEqual(log.slice(-3), ['mount hot@3 state={"n":20}', 'suspend hot@3', 'dispose hot@3'], '2 回目の差し替えのあと、保存値を書く');
  assert.equal(stub.recycled(), 1);
});

test('宣言（manifest）が変わった版は差し替えず、保存値を書いて画面を作り直す', async () => {
  const dr = await import('../src/devReload.ts');
  sys.registerApp(hotApp(1));
  show(slot(), 'h', 'hot', boot());
  hotModules['9'] = hotApp(9, { title: '名前が変わった' });
  const stub = devStub();
  dr.startDevReload(stub.api as never, { apps: [], reloadLimit: 99 }, devDeps);
  log.length = 0;
  stub.build(built('hot', '9'));
  await settle();
  assert.deepEqual(log, ['suspend hot@1', 'dispose hot@1']);
  assert.equal(stub.recycled(), 1);
});

test('AppModule の無いビルドは捨てて、動いている版を残す', async () => {
  const dr = await import('../src/devReload.ts');
  sys.registerApp(hotApp(1));
  show(slot(), 'h', 'hot', boot());
  const stub = devStub();
  dr.startDevReload(stub.api as never, { apps: [], reloadLimit: 99 }, { ...devDeps, importModule: async () => ({ x: 1 }) });
  log.length = 0;
  stub.build(built('hot', 'bad'));
  await settle();
  assert.deepEqual(log, []);
  assert.equal(sys.isLeafAwake('h'), true);
});

test('アプリを替えた葉は、前のアプリの保存値を書かず、次のアプリへも渡さない。遅れた書き込みも捨てる', () => {
  const b = boot();
  const s = slot();
  b.states.sw = { version: 1, value: { n: 3 } };
  delete saved.sw;
  show(s, 'sw', 'counter', b);
  const old = lastCtx;
  show(s, 'sw', 'term', b);
  assert.deepEqual(log.slice(-2), ['dispose counter', 'mount term state=undefined']);
  (old?.host as unknown as { storage: { save: (v: Counter) => void } }).storage.save({ n: 9 });
  assert.equal(saved.sw, undefined);
  assert.equal(b.states.sw, undefined);
});

test('割り当ての取り込みは、葉が見えなくなったらやめ、ほかの葉へ打ったキーを奪わない', async () => {
  const { offerKey } = await import('../src/learn.ts');
  sys.registerApp(counterApp('learner', { capabilities: ['bindings'] }) as unknown as AppModule);
  const s = slot();
  show(s, 'l', 'learner', boot());
  const got: unknown[] = [];
  (lastCtx?.host as unknown as { bindings: { learn: (fn: (i: unknown) => void) => void } }).bindings.learn((i) => got.push(i));
  sys.hideLeaf(s, 'l');
  await settle();
  assert.deepEqual(got, [undefined]);
  assert.equal(offerKey('ctrl+k'), false);
});

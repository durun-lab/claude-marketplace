// システム層の画面側。アプリの登録と mount、保存値の版の照合、ブラウザペインの生かし方を受け持つ。素の TS で書く。
import type { AppManifest, AppModule, Binding, CommandState, EventsFor, HostFor, Intent, PaneHost, PaneView, Rect } from '@durun-os/sdk';
import { attentionHost } from './attentionClient.ts';
import { authHost, authManage } from './authClient.ts';
import { bindingsHost } from './bindingsClient.ts';
import { appBusApi, type BusClient, createBusClient } from './bus.ts';
import { registerAppCommands, stateArgs } from './commands.ts';
import { contextsControl, contextsHost, followContextNames } from './contexts.ts';
import { createLifecycle, DEFAULT_SUSPEND_AFTER_MS, type LifecycleOptions } from './lifecycle.ts';
import { PTY_APP, ptyHost } from './pty.ts';
import { reviewsHost } from './reviews.ts';
import { sessionsControl, sessionsHost } from './sessions.ts';
import { followAccounts } from './usage.ts';
import { settingsHost } from './settingsClient.ts';
import type { SystemCtx } from './systemCommands.ts';
import type { AppStateRow, Boot, LayoutAction, LeafCounts, ShellApi } from './types.ts';

declare global {
  interface Window {
    shell: ShellApi;
  }
}

const registry = new Map<string, AppModule>();
export const registerApp = <M extends AppManifest, S>(m: AppModule<M, S>): void => {
  registry.set(m.manifest.id, m as unknown as AppModule);
  registerAppCommands(
    m.manifest.id,
    m.manifest.commands,
    (localId, args, ctx: SystemCtx) => runAppCommand(ctx.frontLeaves(), m.manifest.id, localId, args),
    (localId, args, ctx: SystemCtx) => {
      const own = appCommandState(ctx.frontLeaves(), m.manifest.id, localId, args);
      // 入力と同じく、この画面に受ける葉が無いときだけ外へ出した窓の葉を見る。
      return own === null ? outerStates.get(appStateKey(`${m.manifest.id}.${localId}`, args)) : own;
    },
  );
};
export const appOf = (id: string): AppModule | undefined => registry.get(id);
export const apps = (): AppModule[] => [...registry.values()];

// ─── イベントと資源 ───────────────────────────────────────────────────────

let bus: BusClient | undefined;
const busClient = (): BusClient => (bus ??= createBusClient(window.shell.bus));

/** 登録したアプリの宣言をサーバーへ送り、サーバーからの流れをアプリへ振り分ける。 */
export const startBus = (): void => {
  window.shell.bus.onMessage(busClient().handle);
  window.shell.bus.declare(apps().map((a) => ({ id: a.manifest.id, emits: [...(a.manifest.events?.emits ?? [])], subscribes: [...(a.manifest.events?.subscribes ?? [])] })));
};

export const watchContextNames = (onNames: Parameters<typeof followContextNames>[1]): void => followContextNames(busClient(), onNames);
export const watchAccounts = (onList: Parameters<typeof followAccounts>[1]): void => followAccounts(busClient(), onList);

// ─── ブラウザペイン ───────────────────────────────────────────────────────

type PaneSlot = { el: HTMLElement; live: boolean; img?: HTMLImageElement; listeners: Set<(v: PaneView) => void> };
const panes = new Map<string, PaneSlot>();
/** セッションに貸しているペイン。ホストが流す PaneView の lease から追う。貸している間は葉を休ませない。 */
const leased = new Set<string>();

const ninePoints = (r: DOMRect): [number, number][] => {
  const pts: [number, number][] = [];
  for (const fx of [0.02, 0.5, 0.98]) for (const fy of [0.02, 0.5, 0.98]) pts.push([r.left + r.width * fx, r.top + r.height * fy]);
  return pts;
};

const intersect = (a: DOMRect, b: DOMRect): DOMRect | undefined => {
  const l = Math.max(a.left, b.left);
  const t = Math.max(a.top, b.top);
  const w = Math.min(a.right, b.right) - l;
  const h = Math.min(a.bottom, b.bottom) - t;
  return w >= 2 && h >= 2 ? new DOMRect(l, t, w, h) : undefined;
};

/**
 * el の上に何も重なっていなければ真。el の 9 点に加え、重なりうる要素（data-overlay を付けた枠やメニュー）と交わる部分の 9 点も当てる。
 * 9 点だけでは、ペインの端を少し覆う枠を見落とし、ペインが枠の上に描かれる。並べ方の種類によらず同じ判定で済む。
 */
const uncovered = (el: HTMLElement): boolean => {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const pts = ninePoints(r);
  for (const o of document.querySelectorAll<HTMLElement>('[data-overlay]')) {
    if (o.contains(el) || el.contains(o)) continue;
    const i = intersect(r, o.getBoundingClientRect());
    if (i) pts.push(...ninePoints(i));
  }
  return pts.every(([x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && el.contains(hit);
  });
};

const rectOf = (el: HTMLElement): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

const showImage = (slot: PaneSlot, url: string): void => {
  slot.img ??= Object.assign(document.createElement('img'), { className: 'pane-frozen', alt: '' });
  if (url) slot.img.src = url;
  if (!slot.img.isConnected) slot.el.append(slot.img);
};

const refreshPane = async (id: string, slot: PaneSlot): Promise<void> => {
  const live = document.body.dataset.dragging !== '1' && uncovered(slot.el);
  const was = slot.live;
  // 待つ前に決める。待つ間に次の判定が来て、窓の外へ出した後のペインをもう一度撮らないように。
  slot.live = live;
  if (live) {
    slot.img?.remove();
    window.shell.pane.place(id, rectOf(slot.el));
  } else if (was) {
    const url = await window.shell.pane.freeze(id);
    if (!slot.live) showImage(slot, url);
  }
};

let scheduled = false;
/** 画面が変わったら、次の描画の前にペインの位置と生かし方を決め直す。 */
export const schedulePanes = (): void => {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    for (const [id, slot] of panes) if (slot.el.isConnected) void refreshPane(id, slot);
  });
};

export const startPaneWatch = (): void => {
  new MutationObserver(schedulePanes).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'data-dragging', 'open'] });
  window.addEventListener('resize', schedulePanes);
  window.shell.pane.onView((v) => {
    if (v.lease) leased.add(v.paneId);
    else leased.delete(v.paneId);
    panes.get(v.paneId)?.listeners.forEach((fn) => fn(v));
  });
  window.shell.pane.onImage((id, url) => {
    const slot = panes.get(id);
    if (slot && !slot.live) showImage(slot, url);
  });
};

const paneHost = (id: string, url: string, register: (d: () => void) => void): PaneHost => {
  // 休んでいる間に閉じたビューを、葉の URL から開き直す。開いていれば何もしない。
  window.shell.pane.resume(id, url);
  const slot: PaneSlot = panes.get(id) ?? { el: document.createElement('div'), live: false, listeners: new Set() };
  panes.set(id, slot);
  return {
    attach: (el) => {
      slot.el = el;
      slot.live = true;
      const ro = new ResizeObserver(schedulePanes);
      ro.observe(el);
      register(() => {
        ro.disconnect();
        void window.shell.pane.freeze(id);
        panes.delete(id);
      });
      schedulePanes();
    },
    navigate: (url) => window.shell.pane.navigate(id, url),
    history: (op) => window.shell.pane.history(id, op),
    lend: (s, minutes) => window.shell.pane.lend(id, s.id, s.name, minutes),
    revoke: () => window.shell.pane.revoke(id),
    onView: (fn) => {
      slot.listeners.add(fn);
      register(() => slot.listeners.delete(fn));
      window.shell.pane.hello(id);
    },
  };
};

// ─── mount ─────────────────────────────────────────────────────────────

const stateFor = (mod: AppModule, saved: Boot['states'][string] | undefined): unknown => {
  if (!saved) return undefined;
  if (saved.version === mod.manifest.stateVersion) return saved.value;
  return mod.migrate?.(saved.value, saved.version);
};

/** 後始末は 1 つ失敗しても残りを続ける。アプリの例外で、ほかの解除が漏れないように。 */
const attempt = (fn: () => void): void => {
  try {
    fn();
  } catch (e) {
    console.error('葉の後始末に失敗しました', e);
  }
};

const stateListeners = new Set<() => void>();
/** アプリのコマンドの状態が変わったかもしれないときに呼ぶ。葉が起きたり休んだりしたときも、受ける葉が替わるので呼ぶ。 */
const notifyStates = (): void => {
  for (const fn of stateListeners) fn();
};
export const onCommandStates = (fn: () => void): void => void stateListeners.add(fn);

export type LeafHandle = {
  /** save が偽なら、アプリの suspend() を呼ばず保存値を書き換えない。落ちたアプリの壊れた値を残さないため。 */
  dispose: (save?: boolean) => void;
  setVisible: (visible: boolean) => void;
  /** アプリのコマンドを実行する。このアプリが持っていないコマンドは undefined。 */
  command: (id: string, args: Record<string, unknown>) => boolean | string | undefined;
  /** コマンドのいまの状態。このアプリが持っていないコマンドは null。 */
  state: (id: string, args: Record<string, unknown>) => CommandState | undefined | null;
};

export type MountHooks = { fail: (error: unknown) => void; discardState?: boolean };

export const mountLeaf = (el: HTMLElement, leafId: string, appId: string, intent: Intent, boot: Boot, dispatch: (a: LayoutAction) => void, hooks: MountHooks): LeafHandle => {
  const mod = appOf(appId);
  if (!mod) {
    el.textContent = `アプリ ${appId} は登録されていません。`;
    return { dispose: () => undefined, setVisible: () => undefined, command: () => undefined, state: () => null };
  }
  const disposers: (() => void)[] = [];
  const register = (d: () => void): void => void disposers.push(d);
  const visibleFns = new Set<(visible: boolean) => void>();
  const caps = new Set(mod.manifest.capabilities);
  let closed = false;
  const save = (value: unknown): void => {
    // 葉のアプリを替えた後に、前のアプリの遅れた書き込みが次のアプリの保存値にならないように。
    if (closed) return;
    boot.states[leafId] = { version: mod.manifest.stateVersion, value };
    window.shell.saveState(leafId, mod.manifest.stateVersion, value);
  };
  const bus = appBusApi(appId, mod.manifest.events, busClient(), window.shell.bus, register);
  const host = {
    storage: caps.has('storage') ? { save } : undefined,
    browserPane: caps.has('browserPane') ? paneHost(leafId, intent.target ?? 'about:blank', register) : undefined,
    sessions: caps.has('sessions') ? { ...sessionsHost(window.shell.conversations, bus.resources), ...(caps.has('sessions.control') ? sessionsControl(window.shell.conversations, bus.resources) : {}) } : undefined,
    liveSessions: caps.has('liveSessions') ? { list: () => window.shell.sessions(), base: boot.legacyBase } : undefined,
    resources: caps.has('resources') ? bus.resources : undefined,
    settings: caps.has('settings') ? settingsHost(register) : undefined,
    pty: caps.has('pty') && appId === PTY_APP ? ptyHost(window.shell.pty, bus.resources) : undefined,
    auth: caps.has('auth') ? { ...authHost(window.shell.auth, { id: appId, title: mod.manifest.title }), ...(caps.has('auth.manage') ? authManage(window.shell.auth, register) : {}) } : undefined,
    contexts: caps.has('contexts') ? { ...contextsHost(window.shell.contexts, bus.resources), ...(caps.has('contexts.control') ? contextsControl(window.shell.contexts) : {}) } : undefined,
    changes: caps.has('changes') ? window.shell.changes : undefined,
    reviews: caps.has('reviews') ? reviewsHost(window.shell.reviews, bus.resources) : undefined,
    files: caps.has('files') ? window.shell.files : undefined,
    attention: caps.has('attention') ? attentionHost(register) : undefined,
    bindings: caps.has('bindings') ? bindingsHost(register, (id) => appOf(id)?.manifest.title, (fn) => void visibleFns.add((visible) => !visible && fn())) : undefined,
    open: caps.has('open') ? (next: Intent) => dispatch({ type: 'openIntent', intent: next, near: leafId }) : undefined,
  } as HostFor<AppManifest>;
  const mounted = mod.mount(el, {
    leafId,
    intent,
    state: hooks.discardState ? undefined : stateFor(mod, boot.states[leafId]),
    host,
    events: bus.events as EventsFor<AppManifest>,
    setIntent: (next) => dispatch({ type: 'intent', leaf: leafId, intent: next }),
    statesChanged: notifyStates,
    close: () => dispatch({ type: 'close', node: leafId }),
    register,
    onVisible: (fn) => {
      visibleFns.add(fn);
      register(() => visibleFns.delete(fn));
    },
    fail: hooks.fail,
  });
  return {
    dispose: (saveState = true) => {
      if (saveState) {
        attempt(() => {
          const s = mounted.suspend();
          if (s !== undefined && host.storage) save(s);
        });
      }
      closed = true;
      attempt(() => mounted.dispose?.());
      for (const d of disposers.splice(0)) attempt(d);
    },
    command: (id, args) => {
      const fn = mounted.commands?.[id];
      if (!fn) return undefined;
      try {
        const r = fn(args);
        return typeof r === 'string' ? r : r !== false;
      } catch (e) {
        hooks.fail(e);
        return false;
      }
    },
    state: (id, args) => {
      if (!mounted.commands?.[id]) return null;
      try {
        return mounted.states?.[id]?.(args);
      } catch {
        // 点灯のための読みで葉を止めない。操作は今までどおり効かせ、灯だけ消す。
        return undefined;
      }
    },
    setVisible: (visible) => {
      for (const fn of [...visibleFns]) {
        try {
          fn(visible);
        } catch (e) {
          hooks.fail(e);
        }
      }
    },
  };
};

// ─── 葉の置き場 ─────────────────────────────────────────────────────────
// 木を組み替えても、葉の DOM とアプリを作り直さない（Dockview の考え）。葉は一度 mount したらここで持ち続け、
// 描く場所が変わったら要素を移す。moveBefore() は iframe や入力中の状態を保ったまま移せる。
// 裏に回った葉は 2 段で休ませる（lifecycle.ts）。hidden は要素を残して onVisible(false) を配り、
// 一定時間たつと suspended に落として、要素だけを置き場に残す。見えたら保存値から mount し直す。

type Pooled = {
  el: HTMLElement;
  app: string;
  intent: Intent;
  boot: Boot;
  dispatch: (a: LayoutAction) => void;
  /** 生きているアプリ。suspended と failed の間は無い。 */
  handle?: LeafHandle;
  /** 描画で落ちた。再読み込みを押すまで、この葉だけがエラーの表示になる。 */
  failed?: { error: unknown };
  /** 続けて落ちた回数。2 回目の再読み込みは、保存値が原因かもしれないので初期状態で開く。 */
  crashes: number;
  /** アプリへ最後に知らせた見え方。同じ値を二重に配らない。 */
  visible: boolean;
  /** 落ちた葉の表示を消す関数。描いた部品を外してから、アプリを mount し直す。 */
  clearFailure?: () => void;
};
const pool = new Map<string, Pooled>();
let parking: HTMLElement | undefined;

const SWEEP_MS = 5000;
let clock: () => number = Date.now;
const lifeOptions: LifecycleOptions = {
  now: () => clock(),
  suspendAfterMs: DEFAULT_SUSPEND_AFTER_MS,
  keepAlive: (app) => appOf(app)?.manifest.keepAlive === true,
  pinned: (leafId) => leased.has(leafId),
};
const life = createLifecycle(lifeOptions);

/** 時計と待ち時間を差し替える。テストと、短い待ちで試すときに使う。 */
export const configureLeaves = (o: { now?: () => number; suspendAfterMs?: number }): void => {
  if (o.now) clock = o.now;
  if (o.suspendAfterMs !== undefined) lifeOptions.suspendAfterMs = o.suspendAfterMs;
};

/** この葉が今起きているか。休んでいる葉（hidden、suspended、failed）へはイベントを配らない。 */
export const isLeafAwake = (leafId: string): boolean => life.isAwake(leafId);

export const leafCounts = (): LeafCounts => life.counts();

/**
 * アプリのコマンドを、そのアプリの起きている葉へ届ける。front は手前の葉から並べた葉の id（frontLeaves）で、先に当たる葉が受ける。
 * front に無い葉（別のデスクトップの keepAlive など）は後ろに回す。起きている葉がない、またはコマンドを持たないときは false。
 */
/** 受ける葉がこの画面に無ければ null。外へ出した窓の画面がほかにあるとき、呼び手が次の画面へ回すため。 */
export const runAppCommand = (front: readonly string[], appId: string, localId: string, args: Record<string, unknown>): boolean | string | null => {
  for (const leafId of new Set([...front, ...pool.keys()])) {
    const p = pool.get(leafId);
    if (p?.app !== appId || !life.isAwake(leafId)) continue;
    const r = p.handle?.command(localId, args);
    if (r !== undefined) return r;
  }
  return null;
};

/** runAppCommand と同じ順で探し、コマンドが届く葉の状態を返す。受ける葉がこの画面に無ければ null。 */
export const appCommandState = (front: readonly string[], appId: string, localId: string, args: Record<string, unknown>): CommandState | undefined | null => {
  for (const leafId of new Set([...front, ...pool.keys()])) {
    const p = pool.get(leafId);
    if (p?.app !== appId || !life.isAwake(leafId)) continue;
    const s = p.handle?.state(localId, args);
    if (s !== null) return s;
  }
  return null;
};

const appStateKey = (command: string, args: Record<string, unknown>): string => JSON.stringify([command, Object.entries(args).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** 外へ出した窓の葉の状態。ホストの窓の画面だけが受け取る。 */
let outerStates: ReadonlyMap<string, CommandState | undefined> = new Map();
/** rows は手前の窓から並ぶので、先に当たる窓の状態を採る。 */
export const setOuterStates = (rows: readonly AppStateRow[]): void => {
  const next = new Map<string, CommandState | undefined>();
  for (const r of rows) if (!next.has(r.key)) next.set(r.key, r.state);
  outerStates = next;
};

/** 機器に割り当てたアプリのコマンドのうち、この画面の葉が受けるものの状態。外へ出した窓の画面がホストの窓へ知らせる。 */
export const ownAppStates = (table: readonly Binding[], front: readonly string[]): AppStateRow[] => {
  const rows = new Map<string, AppStateRow>();
  for (const b of table) {
    const [appId = '', localId = ''] = b.command.split('.');
    if ((b.input.kind !== 'midi' && b.input.kind !== 'osc') || !registry.has(appId)) continue;
    const args = stateArgs(b);
    const state = appCommandState(front, appId, localId, args);
    const key = appStateKey(b.command, args);
    if (state !== null) rows.set(key, { key, ...(state ? { state } : {}) });
  }
  return [...rows.values()];
};

/**
 * 指した葉のうち先に当たる、起きていてコマンドを持つ葉へ届ける。マウスの進む・戻るのように、アプリを問わず同じ名前の操作を受けるときに使う。
 * 受ける葉が無ければ null。
 */
export const runLeafCommand = (leaves: readonly string[], localId: string, args: Record<string, unknown>): boolean | string | null => {
  for (const leafId of leaves) {
    const p = pool.get(leafId);
    if (!p || !life.isAwake(leafId)) continue;
    const r = p.handle?.command(localId, args);
    if (r !== undefined) return r;
  }
  return null;
};

/** 起きている葉を持つアプリ。サーバーのバスは、ここに無いアプリへイベントを配らない。 */
const awakeApps = (): string[] => [...new Set([...pool].filter(([id]) => life.isAwake(id)).map(([, p]) => p.app))].sort();

let reported = '';
let reportedAwake: string | undefined;
const reportCounts = (): void => {
  notifyStates();
  const c = JSON.stringify(life.counts());
  if (c !== reported) {
    reported = c;
    window.shell.reportLeaves(life.counts());
  }
  const awake = awakeApps();
  const a = awake.join('\n');
  if (a === reportedAwake) return;
  reportedAwake = a;
  window.shell.bus.awake(awake);
};

const parkingLot = (): HTMLElement => {
  if (parking?.isConnected) return parking;
  parking = Object.assign(document.createElement('div'), { className: 'leaf-parking' });
  parking.setAttribute('aria-hidden', 'true');
  document.body.append(parking);
  return parking;
};

type MoveBefore = { moveBefore?: (node: Node, child: Node | null) => void };

const moveInto = (parent: HTMLElement, el: HTMLElement): void => {
  if (el.parentElement === parent) return;
  const mb = (parent as HTMLElement & MoveBefore).moveBefore;
  if (mb && el.isConnected && parent.isConnected) {
    try {
      mb.call(parent, el, null);
      return;
    } catch {
      // 移せないとき（文書をまたぐなど）は付け替える。
    }
  }
  parent.append(el);
};

const notifyVisible = (p: Pooled, visible: boolean): void => {
  if (!p.handle || p.visible === visible) return;
  p.visible = visible;
  p.handle.setVisible(visible);
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type FailureInfo = { title: string; message: string; reload: () => void };
/** 落ちた葉の表示を el に描き、消す関数を返す。 */
export type FailureView = (el: HTMLElement, info: FailureInfo) => () => void;

/** シェルが部品で描く表示を渡すまでの代わり。システム層は preact に依存しないので、素の DOM で描く。 */
const plainFailure: FailureView = (el, info) => {
  const box = Object.assign(document.createElement('div'), { className: 'leaf-error' });
  Object.assign(box.style, { padding: '12px', fontSize: '13px' });
  const msg = Object.assign(document.createElement('p'), { textContent: `${info.title} が止まりました。` });
  const detail = Object.assign(document.createElement('p'), { textContent: info.message });
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: '再読み込み' });
  button.onclick = info.reload;
  box.append(msg, detail, button);
  el.append(box);
  return () => box.remove();
};
let failureView: FailureView = plainFailure;

/** 落ちた葉の表示を差し替える。見た目をスキンに従わせるため、部品を持つシェルが渡す。 */
export const setFailureView = (view: FailureView): void => {
  failureView = view;
};

const clearFailure = (p: Pooled): void => {
  p.clearFailure?.();
  p.clearFailure = undefined;
};

const renderFailure = (leafId: string, p: Pooled): void => {
  clearFailure(p);
  p.el.textContent = '';
  p.clearFailure = failureView(p.el, { title: appOf(p.app)?.manifest.title ?? p.app, message: errorText(p.failed?.error), reload: () => reloadLeaf(leafId) });
};

/** アプリが落ちた。この葉だけを止めて「再読み込み」の表示に替える。後始末は、落ちた描画の中から呼ばれても壊れないよう、次の microtask に回す。 */
const failLeaf = (leafId: string, error: unknown): void => {
  const p = pool.get(leafId);
  if (!p || p.failed) return;
  p.failed = { error };
  p.crashes++;
  life.fail(leafId);
  const dying = p.handle;
  p.handle = undefined;
  queueMicrotask(() => {
    dying?.dispose(false);
    renderFailure(leafId, p);
    reportCounts();
  });
  reportCounts();
};

const startLeaf = (leafId: string, p: Pooled, discardState = false): void => {
  p.failed = undefined;
  p.visible = true;
  let handle: LeafHandle;
  try {
    handle = mountLeaf(p.el, leafId, p.app, p.intent, p.boot, p.dispatch, { fail: (e) => failLeaf(leafId, e), discardState });
  } catch (e) {
    failLeaf(leafId, e);
    return;
  }
  // mount の最中に fail が呼ばれていたら、その mount の結果は使わない。
  if (p.failed) {
    handle.dispose(false);
    return;
  }
  p.handle = handle;
  life.recovered(leafId);
};

const reloadLeaf = (leafId: string): void => {
  const p = pool.get(leafId);
  if (!p?.failed) return;
  clearFailure(p);
  p.el.textContent = '';
  startLeaf(leafId, p, p.crashes >= 2);
  reportCounts();
};

/** 葉の要素を slot に出す。初めてなら mount する。アプリが替わっていたら作り直す。休んでいたら起こす。 */
export const showLeaf = (slot: HTMLElement, leafId: string, appId: string, intent: Intent, boot: Boot, dispatch: (a: LayoutAction) => void): void => {
  let p = pool.get(leafId);
  if (p && p.app !== appId) {
    // 保存値の形はアプリごとに違うので、前のアプリの分は書かず、起動時に読んだ分も次のアプリへ渡さない。
    p.handle?.dispose(false);
    delete boot.states[leafId];
    clearFailure(p);
    p.el.remove();
    pool.delete(leafId);
    life.forget(leafId);
    p = undefined;
  }
  if (!p) {
    const el = Object.assign(document.createElement('div'), { className: 'leaf' });
    parkingLot().append(el);
    p = { el, app: appId, intent, boot, dispatch, crashes: 0, visible: true };
    pool.set(leafId, p);
    life.track(leafId, appId);
    startLeaf(leafId, p);
  } else {
    p.intent = intent;
    p.boot = boot;
    p.dispatch = dispatch;
    life.show(leafId);
    p.el.inert = false;
    if (!p.handle && !p.failed) startLeaf(leafId, p);
    notifyVisible(p, true);
  }
  moveInto(slot, p.el);
  reportCounts();
};

/** slot に出ていた葉を置き場へ戻し、hidden にする。すでに別の場所へ移っていたら触らない。 */
export const hideLeaf = (slot: HTMLElement, leafId: string): void => {
  const p = pool.get(leafId);
  if (!p || p.el.parentElement !== slot) return;
  moveInto(parkingLot(), p.el);
  life.hide(leafId);
  if (life.phaseOf(leafId) === 'hidden') {
    p.el.inert = true;
    p.crashes = 0;
    // 組み替えで hide の直後に show が来ても、アプリへ見え方の揺れを渡さない。
    queueMicrotask(() => {
      if (life.phaseOf(leafId) === 'hidden') notifyVisible(p, false);
    });
  }
  reportCounts();
};

/** 木の側で変わった Intent を置き場に反映する。ブラウザペインの URL のように、ホストが書き換える値で開き直すため。 */
export const syncLeafIntent = (leafId: string, intent: Intent): void => {
  const p = pool.get(leafId);
  if (p) p.intent = intent;
};

/** hidden の葉を suspended に落とす。落とせたら真。貸しているペインは、ホストが断るので落とさない。 */
const suspendLeaf = async (leafId: string): Promise<boolean> => {
  const p = pool.get(leafId);
  if (!p?.handle || life.phaseOf(leafId) !== 'hidden') return false;
  const usesPane = appOf(p.app)?.manifest.capabilities.includes('browserPane') === true;
  if (usesPane && !(await window.shell.pane.suspend(leafId))) return false;
  // ビューを閉じる間に見える側へ戻っていたら、閉じたビューを開き直して落とすのをやめる。
  if (!p.handle || life.phaseOf(leafId) !== 'hidden') {
    if (usesPane) {
      window.shell.pane.resume(leafId, p.intent.target ?? 'about:blank');
      schedulePanes();
    }
    return false;
  }
  const dying = p.handle;
  p.handle = undefined;
  dying.dispose();
  p.el.textContent = '';
  life.suspended(leafId);
  reportCounts();
  return true;
};

let sweeping = false;
/** 待ち時間を超えた hidden の葉を落とす。落とした葉の id を返す。 */
export const sweepLeaves = async (): Promise<string[]> => {
  if (sweeping) return [];
  sweeping = true;
  try {
    const done: string[] = [];
    for (const id of life.due()) if (await suspendLeaf(id)) done.push(id);
    return done;
  } finally {
    sweeping = false;
  }
};

/** 一定の間隔で sweepLeaves を回す。止めるときは返り値を呼ぶ。 */
export const startLeafWatch = (): (() => void) => {
  const t = setInterval(() => void sweepLeaves(), SWEEP_MS);
  return () => clearInterval(t);
};

export type ReplaceResult = {
  /** 起きていて、新しい版で mount し直した葉（落ちていて見えていた葉も含む）。 */
  remounted: string[];
  /** 裏で hidden だった葉。古い版を止めて suspended にし、見えたときに新しい版で開く。 */
  suspended: string[];
};

/** 葉の要素が、置き場ではなく画面のどこかに付いているか。 */
const shown = (p: Pooled): boolean => !!p.el.parentElement && p.el.parentElement !== parking;

/**
 * 開発中のアプリを新しい版に替える。順は、古い版の suspend（保存値）→ dispose → 新しい版を mount。
 * 木と葉の id は変えず、保存値を ctx.state で渡す。起きている葉だけ mount し直し、hidden の葉は suspended に落として起こさない
 * （見えたときに新しい版で開く）。suspended の葉は、次に見えたときに登録済みの新しい版で開くので触らない。
 */
export const replaceApp = (mod: AppModule): ReplaceResult => {
  const id = mod.manifest.id;
  const result: ReplaceResult = { remounted: [], suspended: [] };
  const targets = [...pool].filter(([, p]) => p.app === id);
  const stopped: [string, Pooled, boolean][] = [];
  for (const [leafId, p] of targets) {
    const dying = p.handle;
    if (!dying) continue;
    const awake = life.isAwake(leafId);
    p.handle = undefined;
    dying.dispose();
    p.el.textContent = '';
    stopped.push([leafId, p, awake]);
  }
  registerApp(mod);
  for (const [leafId, p, awake] of stopped) {
    if (awake) {
      startLeaf(leafId, p);
      result.remounted.push(leafId);
    } else {
      life.suspended(leafId);
      result.suspended.push(leafId);
    }
  }
  // 落ちて「再読み込み」を出している葉は、直した版で自動で立ち上げ直す。
  for (const [leafId, p] of targets) {
    if (!p.failed || !shown(p)) continue;
    clearFailure(p);
    p.el.textContent = '';
    p.crashes = 0;
    startLeaf(leafId, p);
    result.remounted.push(leafId);
  }
  reportCounts();
  return result;
};

/** 起きている葉と hidden の葉を全部 dispose して保存値を書く。画面を作り直す前に呼ぶ。葉は suspended になり、作り直した画面で開き直す。 */
export const flushLeaves = (): void => {
  for (const [leafId, p] of pool) {
    const dying = p.handle;
    if (!dying) continue;
    p.handle = undefined;
    dying.dispose();
    p.el.textContent = '';
    life.suspended(leafId);
  }
  reportCounts();
};

/** 木から消えた葉を閉じる。 */
export const pruneLeaves = (alive: Iterable<string>): void => {
  const keep = new Set(alive);
  for (const [id, p] of pool) {
    if (keep.has(id)) continue;
    p.handle?.dispose();
    clearFailure(p);
    p.el.remove();
    pool.delete(id);
    life.forget(id);
  }
  reportCounts();
};

// システム層の画面側。アプリの登録と mount、保存値の版の照合、ブラウザペインの生かし方を受け持つ。素の TS で書く。
import type { AppManifest, AppModule, EventsFor, HostFor, Intent, PaneHost, PaneView, Rect } from '@durun-os/sdk';
import { appBusApi, type BusClient, createBusClient } from './bus.ts';
import { registerAppCommands } from './commands.ts';
import { settingsHost } from './settingsClient.ts';
import type { Boot, LayoutAction, ShellApi } from './types.ts';

declare global {
  interface Window {
    shell: ShellApi;
  }
}

const registry = new Map<string, AppModule>();
export const registerApp = <M extends AppManifest, S>(m: AppModule<M, S>): void => {
  registry.set(m.manifest.id, m as unknown as AppModule);
  registerAppCommands(m.manifest.id, m.manifest.commands);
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

// ─── ブラウザペイン ───────────────────────────────────────────────────────

type PaneSlot = { el: HTMLElement; live: boolean; img?: HTMLImageElement; listeners: Set<(v: PaneView) => void> };
const panes = new Map<string, PaneSlot>();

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
  window.shell.pane.onView((v) => panes.get(v.paneId)?.listeners.forEach((fn) => fn(v)));
};

const paneHost = (id: string, register: (d: () => void) => void): PaneHost => {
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

export type LeafHandle = { dispose: () => void };

export const mountLeaf = (el: HTMLElement, leafId: string, appId: string, intent: Intent, boot: Boot, dispatch: (a: LayoutAction) => void): LeafHandle => {
  const mod = appOf(appId);
  if (!mod) {
    el.textContent = `アプリ ${appId} は登録されていません。`;
    return { dispose: () => undefined };
  }
  const disposers: (() => void)[] = [];
  const register = (d: () => void): void => void disposers.push(d);
  const caps = new Set(mod.manifest.capabilities);
  const save = (value: unknown): void => {
    boot.states[leafId] = { version: mod.manifest.stateVersion, value };
    window.shell.saveState(leafId, mod.manifest.stateVersion, value);
  };
  const bus = appBusApi(appId, mod.manifest.events, busClient(), window.shell.bus, register);
  const host = {
    storage: caps.has('storage') ? { save } : undefined,
    browserPane: caps.has('browserPane') ? paneHost(leafId, register) : undefined,
    sessions: caps.has('sessions') ? { list: () => window.shell.sessions(), base: boot.legacyBase } : undefined,
    resources: caps.has('resources') ? bus.resources : undefined,
    settings: caps.has('settings') ? settingsHost(register) : undefined,
  } as HostFor<AppManifest>;
  const mounted = mod.mount(el, {
    leafId,
    intent,
    state: stateFor(mod, boot.states[leafId]),
    host,
    events: bus.events as EventsFor<AppManifest>,
    setIntent: (next) => dispatch({ type: 'intent', leaf: leafId, intent: next }),
    register,
  });
  return {
    dispose: () => {
      const s = mounted.suspend();
      if (s !== undefined && host.storage) save(s);
      mounted.dispose?.();
      for (const d of disposers.splice(0)) d();
    },
  };
};

// ─── 葉の置き場 ─────────────────────────────────────────────────────────
// 木を組み替えても、葉の DOM とアプリを作り直さない（Dockview の考え）。葉は一度 mount したらここで持ち続け、
// 描く場所が変わったら要素を移す。moveBefore() は iframe や入力中の状態を保ったまま移せる。

type Pooled = { el: HTMLElement; app: string; handle: LeafHandle };
const pool = new Map<string, Pooled>();
let parking: HTMLElement | undefined;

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

/** 葉の要素を slot に出す。初めてなら mount する。アプリが替わっていたら作り直す。 */
export const showLeaf = (slot: HTMLElement, leafId: string, appId: string, intent: Intent, boot: Boot, dispatch: (a: LayoutAction) => void): void => {
  let p = pool.get(leafId);
  if (p && p.app !== appId) {
    p.handle.dispose();
    p.el.remove();
    pool.delete(leafId);
    p = undefined;
  }
  if (!p) {
    const el = Object.assign(document.createElement('div'), { className: 'leaf' });
    parkingLot().append(el);
    p = { el, app: appId, handle: mountLeaf(el, leafId, appId, intent, boot, dispatch) };
    pool.set(leafId, p);
  }
  moveInto(slot, p.el);
};

/** slot に出ていた葉を置き場へ戻す。すでに別の場所へ移っていたら触らない。 */
export const hideLeaf = (slot: HTMLElement, leafId: string): void => {
  const p = pool.get(leafId);
  if (p && p.el.parentElement === slot) moveInto(parkingLot(), p.el);
};

/** 木から消えた葉を閉じる。 */
export const pruneLeaves = (alive: Iterable<string>): void => {
  const keep = new Set(alive);
  for (const [id, p] of pool) {
    if (keep.has(id)) continue;
    p.handle.dispose();
    p.el.remove();
    pool.delete(id);
  }
};

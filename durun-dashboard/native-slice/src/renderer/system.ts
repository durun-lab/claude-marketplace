// システム層の画面側。アプリの登録と mount、保存値の版の照合、ブラウザペインの生かし方を受け持つ。素の TS で書く。
import type { Boot, Intent, LayoutAction, PaneView, Rect, SessionLite, ShellApi } from '../shared.ts';

declare global {
  interface Window {
    shell: ShellApi;
  }
}

export type Capability = 'storage' | 'browserPane' | 'sessions';

export type AppManifest = {
  id: string;
  title: string;
  icon: string;
  capabilities: readonly Capability[];
  stateVersion: number;
  defaultSize: readonly [number, number];
  /** 古い作りのアプリを包んだもの。移し終えたら外す。 */
  compat?: boolean;
};

/** const 型引数で宣言を受け、capabilities を文字列の配列に広げずに型へ写す。 */
export const defineApp = <const M extends AppManifest>(m: M): M => m;

type PaneHost = {
  /** el の位置にペインを出す。覆われている間は、システムが画像に替える。 */
  attach: (el: HTMLElement) => void;
  navigate: (url: string) => void;
  history: (op: 'back' | 'forward' | 'reload') => void;
  lend: (session: SessionLite, minutes: number) => void;
  revoke: () => void;
  onView: (fn: (v: PaneView) => void) => void;
};

type HostFor<M extends AppManifest> = {
  storage: 'storage' extends M['capabilities'][number] ? { save: (value: unknown) => void } : undefined;
  browserPane: 'browserPane' extends M['capabilities'][number] ? PaneHost : undefined;
  sessions: 'sessions' extends M['capabilities'][number] ? { list: () => Promise<SessionLite[]>; base: string } : undefined;
};

export type AppContext<M extends AppManifest, S> = {
  leafId: string;
  intent: Intent;
  state: S | undefined;
  host: HostFor<M>;
  /** この葉を開き直すための Intent を書き換える。 */
  setIntent: (intent: Intent) => void;
  /** 解除は dispose のときにシステムがまとめてする（Obsidian のプラグインと同じ）。 */
  register: (dispose: () => void) => void;
};

export type Mounted<S> = { suspend: () => S | undefined; dispose?: () => void };

export type AppModule<M extends AppManifest = AppManifest, S = unknown> = {
  manifest: M;
  mount: (el: HTMLElement, ctx: AppContext<M, S>) => Mounted<S>;
  /** 合わなければ undefined を返し、保存値を捨てて初期状態で開く。 */
  migrate?: (old: unknown, fromVersion: number) => S | undefined;
};

const registry = new Map<string, AppModule>();
export const registerApp = <M extends AppManifest, S>(m: AppModule<M, S>): void => {
  registry.set(m.manifest.id, m as unknown as AppModule);
};
export const appOf = (id: string): AppModule | undefined => registry.get(id);
export const apps = (): AppModule[] => [...registry.values()];

// ─── ブラウザペイン ───────────────────────────────────────────────────────

type PaneSlot = { el: HTMLElement; live: boolean; img?: HTMLImageElement; listeners: Set<(v: PaneView) => void> };
const panes = new Map<string, PaneSlot>();

/** el の 9 点が el 自身に当たれば、上に何も重なっていない。並べ方の種類によらず、メニューやダイアログも同じ判定で拾う。 */
const uncovered = (el: HTMLElement): boolean => {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  for (const fx of [0.02, 0.5, 0.98]) {
    for (const fy of [0.02, 0.5, 0.98]) {
      const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
      if (!hit || !el.contains(hit)) return false;
    }
  }
  return true;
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
  if (live) {
    slot.img?.remove();
    window.shell.pane.place(id, rectOf(slot.el));
  } else if (slot.live) {
    showImage(slot, await window.shell.pane.freeze(id));
  }
  slot.live = live;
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
  const host = {
    storage: caps.has('storage') ? { save } : undefined,
    browserPane: caps.has('browserPane') ? paneHost(leafId, register) : undefined,
    sessions: caps.has('sessions') ? { list: () => window.shell.sessions(), base: boot.serverBase } : undefined,
  } as HostFor<AppManifest>;
  const mounted = mod.mount(el, {
    leafId,
    intent,
    state: stateFor(mod, boot.states[leafId]),
    host,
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

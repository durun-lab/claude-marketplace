// アプリが使ってよいものの全部。アプリはこのパッケージだけに依存する（VS Code の vscode.d.ts と同じ考え）。

/** 開く要求。葉はこれと小さな保存値から開き直す（iOS の scene と同じ）。 */
export type Intent = { action: 'view'; type: string; target?: string };

export type Rect = { x: number; y: number; width: number; height: number };

export type SessionLite = { id: string; name: string; status: string };

export type Lease = { sessionId: string; sessionName: string; expiresAt: number };

export type PaneView = {
  paneId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  lease?: Lease;
  /** エージェントが今操作しているメソッド。 */
  agentDoing?: string;
};

export type Capability = 'storage' | 'browserPane' | 'sessions' | 'resources';

/** 出すイベントと受けるイベント。VS Code の contribution points と同じく、マニフェストで宣言する。 */
export type EventDecl = { emits: readonly string[]; subscribes: readonly string[] };

/** 届いたイベント。「資源が変わった」という通知だけで、中身は resources.read で読み直す。 */
export type AppEvent = { name: string; source: string; resource?: string; rev?: number };

export type ResourceSnapshot<V = unknown> = { rev: number; value: V };

/** 差分の受け手。差分は版が 1 つずつ続くときだけ届き、飛んだら全量が snapshot で届く。 */
export type ResourceWatcher<V, P> = {
  snapshot: (value: V, rev: number) => void;
  delta: (patch: P, rev: number) => void;
};

export type AppManifest = {
  id: string;
  title: string;
  icon: string;
  capabilities: readonly Capability[];
  events?: EventDecl;
  stateVersion: number;
  defaultSize: readonly [number, number];
  /** 古い作りのアプリを包んだもの。移し終えたら外す。 */
  compat?: boolean;
};

/** const 型引数で宣言を受け、capabilities を文字列の配列に広げずに型へ写す。 */
export const defineApp = <const M extends AppManifest>(m: M): M => m;

export type PaneHost = {
  /** el の位置にペインを出す。覆われている間は、システムが画像に替える。 */
  attach: (el: HTMLElement) => void;
  navigate: (url: string) => void;
  history: (op: 'back' | 'forward' | 'reload') => void;
  lend: (session: SessionLite, minutes: number) => void;
  revoke: () => void;
  onView: (fn: (v: PaneView) => void) => void;
};

type Declared<M extends AppManifest, K extends keyof EventDecl> = M['events'] extends EventDecl ? M['events'][K][number] : never;

/** 宣言したイベントだけを型で受ける。宣言していないイベントは、実行時にも弾かれる。 */
export type EventsFor<M extends AppManifest> = {
  /** resource を添えると、受けた側がその版と照らして読み直すかを決められる。出した本人には届かない。 */
  emit: (name: Declared<M, 'emits'>, resource?: string) => void;
  on: (name: Declared<M, 'subscribes'>, fn: (e: AppEvent) => void) => void;
};

export type ResourcesApi = {
  /** 全量を読み直す。 */
  read: <V = unknown>(resource: string) => Promise<ResourceSnapshot<V> | undefined>;
  /** 全量を 1 回受け、以後は差分を受ける。解除は dispose のときにシステムがまとめてする。 */
  watch: <V = unknown, P = unknown>(resource: string, watcher: ResourceWatcher<V, P>) => void;
};

/** 宣言した capability だけが値を持つ。宣言していないものは undefined（Fuchsia と同じ）。 */
export type HostFor<M extends AppManifest> = {
  resources: 'resources' extends M['capabilities'][number] ? ResourcesApi : undefined;
  storage: 'storage' extends M['capabilities'][number] ? { save: (value: unknown) => void } : undefined;
  browserPane: 'browserPane' extends M['capabilities'][number] ? PaneHost : undefined;
  sessions: 'sessions' extends M['capabilities'][number] ? { list: () => Promise<SessionLite[]>; base: string } : undefined;
};

export type AppContext<M extends AppManifest, S> = {
  leafId: string;
  intent: Intent;
  state: S | undefined;
  host: HostFor<M>;
  events: EventsFor<M>;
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

export { Button } from '@durun-os/ui';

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

export type Capability = 'storage' | 'browserPane' | 'sessions';

export type AppManifest = {
  id: string;
  title: string;
  icon: string;
  capabilities: readonly Capability[];
  stateVersion: number;
  defaultSize: readonly [number, number];
  /** 真なら、裏に回っても suspended に落とさない。ターミナルのように、dispose すると失うものを持つアプリが宣言する。 */
  keepAlive?: boolean;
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

/** 宣言した capability だけが値を持つ。宣言していないものは undefined（Fuchsia と同じ）。 */
export type HostFor<M extends AppManifest> = {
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
  /** 葉が見えているかの変化を受ける。false の間は描画、タイマー、購読を止める（VS Code の webview の visibility と同じ）。 */
  onVisible: (fn: (visible: boolean) => void) => void;
  /** 描画で回復できない例外を、システムへ渡す。システムがこの葉だけを「再読み込み」の表示に替える。 */
  fail: (error: unknown) => void;
};

export type Mounted<S> = { suspend: () => S | undefined; dispose?: () => void };

export type AppModule<M extends AppManifest = AppManifest, S = unknown> = {
  manifest: M;
  mount: (el: HTMLElement, ctx: AppContext<M, S>) => Mounted<S>;
  /** 合わなければ undefined を返し、保存値を捨てて初期状態で開く。 */
  migrate?: (old: unknown, fromVersion: number) => S | undefined;
};

export { AppBoundary, Button } from '@durun-os/ui';

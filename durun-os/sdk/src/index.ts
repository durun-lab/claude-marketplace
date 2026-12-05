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

export type Capability = 'storage' | 'browserPane' | 'sessions' | 'settings';

// ─── 設定 ───────────────────────────────────────────────────────────────
// 項目はスキーマで宣言し、画面はスキーマから作る（VS Code の contributes.configuration、GNOME の gsettings と同じ考え）。

export type SettingValue = string | number | boolean;

type SettingBase = {
  /** 「範囲.名前」の形。アプリが足す項目は「アプリの id.」で始める。 */
  key: string;
  title: string;
  description?: string;
  /** 並べるカテゴリの id。アプリの項目で省くと、そのアプリのカテゴリに入る。 */
  category?: string;
};

export type SettingOption = { value: string; label: string; description?: string };

export type SettingSchema =
  | (SettingBase & { type: 'enum'; default: string; options: readonly SettingOption[] })
  | (SettingBase & { type: 'boolean'; default: boolean })
  | (SettingBase & { type: 'number'; default: number; min?: number; max?: number; step?: number })
  | (SettingBase & { type: 'string'; default: string });

/** コントロールパネルのカテゴリ（XP のカテゴリの表示に倣う）。 */
export type SettingCategory = { id: string; title: string; icon: string; description: string };

export type SettingsHost = {
  /** 登録された全部の項目。検証を通らなかった項目は入らない。 */
  schemas: () => SettingSchema[];
  categories: () => SettingCategory[];
  /** 未設定、または型の合わない値は既定値を返す。スキーマに無いキーは undefined。 */
  get: (key: string) => SettingValue | undefined;
  /** 既定値から変えてあれば真。 */
  changed: (key: string) => boolean;
  /** 保存はメインがする。型の合わない値はメインが捨てる。 */
  set: (key: string, value: SettingValue) => void;
  reset: (key: string) => void;
  /** どれかの値が変わったら呼ぶ。解除は dispose のときにシステムがする。 */
  onChange: (fn: () => void) => void;
};

export type AppManifest = {
  id: string;
  title: string;
  icon: string;
  capabilities: readonly Capability[];
  stateVersion: number;
  defaultSize: readonly [number, number];
  /** このアプリが足す設定の項目。キーは「アプリの id.」で始める。 */
  settings?: readonly SettingSchema[];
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
  settings: 'settings' extends M['capabilities'][number] ? SettingsHost : undefined;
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

// 部品とその props の型。見た目はスキン（<html data-skin>）に従う。
export * from '@durun-os/ui';

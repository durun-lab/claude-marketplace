// アプリが使ってよいものの全部。アプリはこのパッケージだけに依存する（VS Code の vscode.d.ts と同じ考え）。
import type { AttentionHost } from './attention.ts';
import type { ChangesHost } from './changes.ts';
import type { FilesHost } from './files.ts';
import type { BindingsHost, CommandState } from './bindings.ts';
import type { ContextId, ContextsControl, ContextsHost } from './contexts.ts';
import type { ReviewsHost } from './reviews.ts';
import type { PtyHost, ResourceWatcher, SessionsControl, SessionsHost } from './sessions.ts';

/**
 * 開く要求。葉はこれと小さな保存値から開き直す（iOS の scene と同じ）。type は開くアプリの id。
 * context は葉がどのコンテキストのものかを示し、open に渡すと同じコンテキストの葉の隣に開く。
 */
/** title は葉の見出し。アプリが setIntent で入れると、窓の見出しとタスクバーのボタンがアプリ名の代わりに出す（無ければアプリ名）。 */
export type Intent = { action: 'view'; type: string; target?: string; context?: ContextId; title?: string };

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

/**
 * sessions は会話を読むだけ、sessions.control は起動を伴う操作を足す。liveSessions は動いている Claude Code の一覧（ペインの貸し先）。
 * pty は durun-os の端末で、宣言できるのは端末のアプリ（id が terminal）だけ。auth は仲介した要求、auth.manage は秘密の登録・削除と許可の取り消し。
 * contexts はコンテキストを読むだけ、contexts.control は閉じる・開き直す・引き継ぐを足す。open は Intent を出して葉を開く。changes は会話の作業フォルダの git の差分を読むだけ。
 * files はこの PC のフォルダの一覧とファイルの中身を読み、ファイルを既定のアプリで開く。bindings は入力とコマンドの割り当て表を読み書きする。attention は要対応の会話の一覧を読み、その会話の葉を前に出す。
 * reviews は会話が頼んだ差分のレビューを読み、答えを会話へ送る。
 */
export type Capability = 'storage' | 'browserPane' | 'sessions' | 'sessions.control' | 'liveSessions' | 'resources' | 'settings' | 'pty' | 'auth' | 'auth.manage' | 'contexts' | 'contexts.control' | 'open' | 'changes' | 'files' | 'bindings' | 'attention' | 'reviews';

/** 出すイベントと受けるイベント。VS Code の contribution points と同じく、マニフェストで宣言する。 */
export type EventDecl = { emits: readonly string[]; subscribes: readonly string[] };

/** 届いたイベント。「資源が変わった」という通知だけで、中身は resources.read で読み直す。 */
export type AppEvent = { name: string; source: string; resource?: string; rev?: number };

export type ResourceSnapshot<V = unknown> = { rev: number; value: V };


// ─── 設定 ───────────────────────────────────────────────────────────────
// 項目はスキーマで宣言し、画面はスキーマから作る（VS Code の contributes.configuration、GNOME の gsettings と同じ考え）。

export type SettingValue = string | number | boolean;

type SettingBase = {
  /** 「範囲.名前」の形。アプリが足す項目は「アプリの id.」で始める。 */
  key: string;
  /** 項目名。文にせず、機能の名前（名詞）にする。時間・回数・割合は値の側に `unit` で出す。 */
  title: string;
  /** コントロールパネルの左の欄に、この項目を操作しているときだけ出す説明。1〜2 文で、何が起きるかを書く。 */
  help?: string;
  /** 並べるカテゴリの id。アプリの項目で省くと、そのアプリのカテゴリに入る。 */
  category?: string;
  /** コントロールパネルに出さない。アプリの画面で足し引きする値（お気に入りなど）を、全部の窓で共有して保存するときに使う。 */
  hidden?: boolean;
};

export type SettingOption = { value: string; label: string; description?: string };

export type SettingSchema =
  | (SettingBase & { type: 'enum'; default: string; options: readonly SettingOption[] })
  | (SettingBase & { type: 'boolean'; default: boolean })
  | (SettingBase & { type: 'number'; default: number; min?: number; max?: number; step?: number; /** 値の後ろに出す単位（'分'、'回'、'%'）。 */ unit?: string })
  | (SettingBase & { type: 'string'; default: string })
  /** 画像のファイル。値は保存した画像の名前で、空なら画像なし。画像はメインが預かる。 */
  | (SettingBase & { type: 'image'; default: string });

/** コントロールパネルのカテゴリ（XP のカテゴリの表示に倣う）。 */
export type SettingCategory = { id: string; title: string; icon: string };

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
  /** image 型の項目に画像を渡す。メインが保存し、種類か大きさが合わなければ捨てる。 */
  setImage: (key: string, file: File) => Promise<void>;
  /** URL（https のみ）の画像をメインが取って保存する。取れなければ偽。 */
  setImageUrl: (key: string, url: string) => Promise<boolean>;
  /** image 型の項目の値を、画面から読める URL にする。空なら undefined。 */
  imageUrl: (key: string) => string | undefined;
  /** どれかの値が変わったら呼ぶ。解除は dispose のときにシステムがする。 */
  onChange: (fn: () => void) => void;
};

// ─── 認証の仲介 ─────────────────────────────────────────────────────────
// 秘密そのものはアプリに渡さない。アプリは「このプロバイダのこのスコープ」を求め、許されたら仲介の経由で要求を送る（VS Code の AuthenticationProvider と同じ形）。

/** 仲介に頼む要求。ヘッダーの付与と宛先の照合はサーバーがする。 */
export type BrokeredRequest = { url: string; method?: string; headers?: Record<string, string>; body?: string };

/** 仲介した要求の答え。本文は文字列で、大きすぎると断られる。リダイレクトは辿らず、そのまま返す。 */
export type BrokeredResponse = { status: number; headers: Record<string, string>; body: string };

/** 許可の記録の 1 行。アプリ × プロバイダ × スコープ。 */
export type AuthGrant = { app: string; provider: string; scope: string };

/** 登録済みの秘密の見出し。値は含まない。 */
export type SecretInfo = { provider: string; origins: string[]; header: string };

export type AuthSnapshot = { secrets: SecretInfo[]; grants: AuthGrant[] };

export type SecretInput = { origins: string[]; value: string; header?: string; prefix?: string };

export type AuthHost = {
  /** 許可を求める。許可済みなら確認を出さずに true。人間が断ると false。 */
  request: (provider: string, scope: string) => Promise<boolean>;
  /** 許可済みの provider と scope で要求を送る。宛先が登録した送り先の外、許可が無いときは reject する。 */
  fetch: (provider: string, scope: string, req: BrokeredRequest) => Promise<BrokeredResponse>;
};

export type AuthManage = {
  list: () => Promise<AuthSnapshot>;
  /** 同じ provider は上書きする。 */
  setSecret: (provider: string, input: SecretInput) => Promise<void>;
  removeSecret: (provider: string) => Promise<void>;
  revoke: (grant: AuthGrant) => Promise<void>;
  /** 登録か許可が変わったら呼ぶ。 */
  onChange: (fn: () => void) => void;
};

/** コマンドの引数。number の range は、つまみやフェーダーの値を写す先の範囲（最小, 最大）。 */
export type CommandArg = {
  name: string;
  /** 割り当ての画面に出す名前（名詞）。無ければ name を出す。 */
  title?: string;
  type: 'number' | 'string' | 'boolean';
  range?: readonly [number, number];
  /** string の取りうる値。 */
  enum?: readonly string[];
  optional?: boolean;
};

/** アプリがマニフェストで宣言する外から呼べる操作。id はアプリ内で一意で、システムでは `<アプリの id>.<id>` になる。 */
export type CommandDecl = {
  id: string;
  title: string;
  args: readonly CommandArg[];
  /** 真なら、人間以外の呼び手は人間の確認を通す。 */
  confirm?: boolean;
  /** 既定のキー（`ctrl+alt+n` の書き方）。入力欄にいない間だけ効く。上書きの表で変えられる。 */
  key?: string;
};

export type AppManifest = {
  id: string;
  title: string;
  icon: string;
  capabilities: readonly Capability[];
  events?: EventDecl;
  stateVersion: number;
  defaultSize: readonly [number, number];
  /** 真なら、裏に回っても suspended に落とさない。ターミナルのように、dispose すると失うものを持つアプリが宣言する。 */
  keepAlive?: boolean;
  /** 外から呼べる操作。キーや機器の割り当て表から呼ばれる。 */
  commands?: readonly CommandDecl[];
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
  sessions: 'sessions' extends M['capabilities'][number] ? SessionsHost & ('sessions.control' extends M['capabilities'][number] ? SessionsControl : unknown) : undefined;
  liveSessions: 'liveSessions' extends M['capabilities'][number] ? { list: () => Promise<SessionLite[]>; base: string } : undefined;
  settings: 'settings' extends M['capabilities'][number] ? SettingsHost : undefined;
  pty: 'pty' extends M['capabilities'][number] ? PtyHost : undefined;
  auth: 'auth' extends M['capabilities'][number] ? AuthHost & ('auth.manage' extends M['capabilities'][number] ? AuthManage : unknown) : undefined;
  contexts: 'contexts' extends M['capabilities'][number] ? ContextsHost & ('contexts.control' extends M['capabilities'][number] ? ContextsControl : unknown) : undefined;
  changes: 'changes' extends M['capabilities'][number] ? ChangesHost : undefined;
  files: 'files' extends M['capabilities'][number] ? FilesHost : undefined;
  attention: 'attention' extends M['capabilities'][number] ? AttentionHost : undefined;
  reviews: 'reviews' extends M['capabilities'][number] ? ReviewsHost : undefined;
  bindings: 'bindings' extends M['capabilities'][number] ? BindingsHost : undefined;
  /** Intent の type のアプリで葉を開き、この葉の隣に置く。 */
  open: 'open' extends M['capabilities'][number] ? (intent: Intent) => void : undefined;
};

export type AppContext<M extends AppManifest, S> = {
  leafId: string;
  intent: Intent;
  state: S | undefined;
  host: HostFor<M>;
  events: EventsFor<M>;
  /** この葉を開き直すための Intent を書き換える。 */
  setIntent: (intent: Intent) => void;
  /** Mounted の states が返す値が変わったことを知らせる。機器の点灯を引き直すため。 */
  statesChanged: () => void;
  /** この葉を閉じる。 */
  close: () => void;
  /** 解除は dispose のときにシステムがまとめてする（Obsidian のプラグインと同じ）。 */
  register: (dispose: () => void) => void;
  /** 葉が見えているかの変化を受ける。false の間は描画、タイマー、購読を止める（VS Code の webview の visibility と同じ）。 */
  onVisible: (fn: (visible: boolean) => void) => void;
  /** 描画で回復できない例外を、システムへ渡す。システムがこの葉だけを「再読み込み」の表示に替える。 */
  fail: (error: unknown) => void;
};

/**
 * アプリのコマンドの実行。キーは宣言の id。false を返すと効かなかったものとして扱い、キーは OS やページへ返る。
 * 文字列を返すと効いたものとして扱い、エージェントが MCP で呼んだときはその文字列を結果として渡す。
 */
export type CommandHandlers = Record<string, (args: Record<string, unknown>) => boolean | string | void>;

/** コマンドのいまの状態。キーは宣言の id で、args は割り当てに書いた引数。割り当てた機器のボタンの点灯になる。無いコマンドは消灯のまま。 */
export type CommandStates = Record<string, (args: Record<string, unknown>) => CommandState | undefined>;

export type Mounted<S> = { suspend: () => S | undefined; dispose?: () => void; commands?: CommandHandlers; states?: CommandStates };

export type AppModule<M extends AppManifest = AppManifest, S = unknown> = {
  manifest: M;
  mount: (el: HTMLElement, ctx: AppContext<M, S>) => Mounted<S>;
  /** 合わなければ undefined を返し、保存値を捨てて初期状態で開く。 */
  migrate?: (old: unknown, fromVersion: number) => S | undefined;
};

// 会話とコンテキストと差分の契約。
export type * from './sessions.ts';
export type * from './contexts.ts';
export type * from './changes.ts';
export type * from './reviews.ts';
export type * from './files.ts';
export type * from './attention.ts';
export type * from './bindings.ts';

// 部品とその props の型。見た目はスキン（<html data-skin>）に従う。
export * from '@durun-os/ui';

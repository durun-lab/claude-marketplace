// システム層とホストの間の約束。アプリには見せない。
import type { Account, AddAccountOptions, AppManifest, AuthGrant, AuthSnapshot, Binding, BrokeredRequest, BrokeredResponse, ChangesHost, CommandState, Context, ContextAbout, ContextDoc, ContextDocChange, ContextId, ContextSummary, Conversation, Delivery, FilesHost, Handover, HistoryPage, InputSpec, Intent, PageOptions, PendingAnswer, PaneView, PtyInfo, Rect, ReviewsHost, SecretInput, SendMessage, SessionLite, SettingValue, StartOptions, SwitchAccountOptions, SwitchAccountResult } from '@durun-os/sdk';
import type { AttentionView } from './attention.ts';
import type { CommandOutcome, OscState } from './commands.ts';
import type { SettingsDoc } from './settings.ts';

/** device があれば、エージェントではなく機器の入力からの呼び出し。confirmed は、ホストの窓で人間に確かめ終えたこと。 */
export type AgentCommandCall = { sessionId: string; command: string; args: Record<string, unknown>; device?: { id?: string; confirmed?: true } };

/** 外の窓の葉が返した、アプリのコマンドの状態。key はコマンドと引数から作る（appStateKey）。 */
export type AppStateRow = { key: string; state?: CommandState };

export type ContainerLayout = 'free' | 'split' | 'tabs' | 'grid';
/** free の子の矩形と重なり順。order は奥から手前の順。 */
/** area は rects を並べたときのデスクトップの大きさ。ホストの窓の大きさが変わったら、整列した枠をこれから新しい大きさへ伸ばす。 */
export type FreeProps = { rects: Record<string, Rect>; order: string[]; minimized?: string[]; maximized?: string; area?: { width: number; height: number } };
export type SplitProps = { dir: 'row' | 'column'; ratios: number[] };
export type TabsProps = { active: string };
export type GridProps = { cols: number };
export type ContainerProps = FreeProps | SplitProps | TabsProps | GridProps;

/** by は、この葉を開いた会話。人間が開いた葉には無く、エージェントが閉じてよい葉かの判定に使う。 */
export type LeafNode = { id: string; kind: 'leaf'; app: string; intent: Intent; by?: string };
export type ContainerNode = {
  id: string;
  kind: 'container';
  layout: ContainerLayout;
  props: ContainerProps;
  children: string[];
  /** 並べ方を切り替えたとき、前の並べ方の props を残す。戻したときに矩形や比率を戻すため（i3 と同じく子は保つ）。 */
  memo?: Partial<Record<ContainerLayout, ContainerProps>>;
};
export type LayoutNode = LeafNode | ContainerNode;

/** 仮想デスクトップ。木の根を 1 つずつ持つ。 */
export type Workspace = { id: string; name: string; rootId: string };

/**
 * ホストの窓の外へ出した窓。OS の窓 1 つを 1 組のタイルとして使う。
 * 根は、中の窓を 1 つだけ最大化して持つ自由配置。中の窓の見出しが OS の窓の見出しになる。
 */
export type OuterWindow = { id: string; rootId: string; bounds: Rect };

/** ホストの窓の上を動く外の窓。x と y はホストの画面の座標、w・h・ox・oy は窓の大きさと掴んだ位置。drop で離した。 */
export type OuterDrag = { id: string; node: string; x: number; y: number; w: number; h: number; ox: number; oy: number; drop?: boolean };

/**
 * しまった部分木 1 つ。parent は外す直前の親で、並び・比率・矩形・最大化を戻すのに使う。
 * home は元のデスクトップか外の窓、frame は親も隣も無くなっていたときに浮かせる矩形。
 */
export type ShelvedPart = { root: string; nodes: Record<string, LayoutNode>; parent: ContainerNode; home: { workspace?: string; outer?: OuterWindow }; frame: Rect };

export type LayoutDoc = {
  version: 2;
  /** OS のウィンドウ。どのデスクトップを出しているかを持つ。 */
  windows: { bounds: Rect; workspace: string }[];
  workspaces: Workspace[];
  nodes: Record<string, LayoutNode>;
  outer?: OuterWindow[];
  /** 閉じたコンテキストの窓の配置。外した順に並べる。 */
  shelf?: Record<ContextId, ShelvedPart[]>;
};

/** アプリを選んでいない葉。シェルがアプリの選び手を出す（Blender の、枠と中身の種類を分ける考え）。 */
export const EMPTY_APP = 'empty';

export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center';

/** ノードを置く先。 */
export type Place =
  | { kind: 'float'; parent: string; rect: Rect }
  | { kind: 'dock'; target: string; zone: Zone }
  | { kind: 'append'; parent: string };


/** 木の変更は全部これを通す。保存、セッションからの操作、undo を同じ入口にするため（Wave Terminal、FlexLayout）。 */
export type LayoutAction =
  | { type: 'move'; parent: string; child: string; rect: Rect }
  /** group は、同じコンテキストの窓も続けて手前に出す。 */
  | { type: 'raise'; parent: string; child: string; group?: boolean }
  | { type: 'ratios'; parent: string; ratios: number[] }
  | { type: 'open'; app: string; intent: Intent; to: Place }
  /** Intent の type のアプリで開く。置き場所は木が決める（near の葉の隣、無ければ同じコンテキストの葉の隣で、by の会話を出す葉を先にする）。 */
  /** behind は、浮かせるときに今の窓の奥へ置く。エージェントが開く窓で、人間の手前の窓とキーの送り先を替えないため。 */
  | { type: 'openIntent'; intent: Intent; near?: string; by?: string; behind?: boolean }
  | { type: 'relocate'; node: string; to: Place }
  | { type: 'close'; node: string }
  | { type: 'intent'; leaf: string; intent: Intent }
  | { type: 'setApp'; leaf: string; app: string; intent: Intent }
  | { type: 'relayout'; node: string; layout: ContainerLayout; dir?: SplitProps['dir'] }
  | { type: 'activeTab'; parent: string; child: string }
  | { type: 'gridCols'; parent: string; cols: number }
  | { type: 'minimize'; parent: string; child: string; on: boolean }
  | { type: 'maximize'; parent: string; child: string; on: boolean }
  | { type: 'tile'; parent: string; area: Rect; how: 'cascade' | 'align' }
  | { type: 'rects'; parent: string; rects: Record<string, Rect> }
  /** いくつかのアクションを順に当て、undo では 1 回で戻す。 */
  | { type: 'batch'; actions: LayoutAction[] }
  /** デスクトップの大きさが変わった。整列した枠を新しい大きさへ伸ばす。 */
  | { type: 'fit'; parent: string; area: { width: number; height: number } }
  /** node をホストの窓の外へ出し、OS の窓 id にする。bounds は画面の座標。 */
  | { type: 'outer/open'; node: string; id: string; bounds: Rect }
  | { type: 'outer/close'; id: string }
  | { type: 'outer/bounds'; id: string; bounds: Rect }
  /** 外の窓の中身をまとめて、ホストの窓の今のデスクトップへ戻す。rect を省くと、外の窓が今ある位置に置く。 */
  | { type: 'outer/rejoin'; id: string; rect?: Rect }
  /** コンテキストの葉を木から外して、配置をしまう。 */
  | { type: 'context/close'; id: ContextId }
  /** しまった配置を戻す。しまった配置もそのコンテキストの葉も無ければ、intents を左から並べて開く。 */
  | { type: 'context/reopen'; id: ContextId; intents: Intent[] }
  | { type: 'ws/add'; name: string }
  | { type: 'ws/switch'; id: string }
  | { type: 'ws/rename'; id: string; name: string }
  | { type: 'ws/remove'; id: string }
  | { type: 'ws/duplicate'; id: string }
  | { type: 'ws/send'; node: string; id: string }
  | { type: 'undo' }
  | { type: 'redo' };

/** エージェントの操作を人間に確かめた答え。busy は、ほかの確認が出ていて尋ねられなかった。 */
export type ConfirmAnswer = 'yes' | 'no' | 'busy';

export type ServerStatus = { base: string; state: 'connected' | 'no-token' | 'unsupported' | 'offline' };

export type History = { canUndo: boolean; canRedo: boolean };

export type Boot = {
  doc: LayoutDoc;
  states: Record<string, { version: number; value: unknown }>;
  serverBase: string;
  /** 互換のアプリが包む、いまのダッシュボードの画面の URL。 */
  legacyBase: string;
  startedAt: number;
  /** この画面が外へ出した窓なら、その id。ホストの窓なら無い。 */
  winId?: string;
  /** 裏に回った葉を suspended に落とすまでの時間。試すときだけ短くする。 */
  suspendAfterMs?: number;
  settings: SettingsDoc;
  /** 人が書いた割り当ての上書き。 */
  bindings: Binding[];
};

/** 画面の葉を休み方ごとに数えたもの。メモリの増減と並べて読む。 */
export type LeafCounts = { active: number; hidden: number; suspended: number; failed: number };

export type Metrics = { startupMs?: number; switchMs?: number; memoryMb: number; processes: number; leaves?: LeafCounts };

/** サーバーが流す 1 件（server/src/protocol.ts の BusMessage と同じ形。ホストが中継する）。 */
export type BusMessage =
  | { kind: 'hello'; epoch: string }
  | { kind: 'event'; name: string; source: string; resource?: string; rev?: number; to: string[] }
  | { kind: 'delta'; resource: string; from: number; to: number; patch: unknown }
  | { kind: 'reset'; resource: string; rev: number }
  | { kind: 'osc'; address: string; value: number };

export type BusDecl = { id: string; emits: string[]; subscribes: string[] };

/** アプリをまたぐイベントと資源の窓口。サーバーとの HTTP はホストが持つ。 */
export type BusLink = {
  /** 全アプリの宣言を丸ごと送る。再接続のたびにホストが送り直す。 */
  declare: (apps: BusDecl[]) => void;
  /** この画面で起きている葉を持つアプリ。ホストが全部の窓の分を合わせ、サーバーはそこにだけイベントを配る。 */
  awake: (apps: string[]) => void;
  /** 宣言していないイベントはサーバーが弾き、理由を reject で返す。 */
  emit: (app: string, name: string, resource?: string) => Promise<void>;
  read: (resource: string) => Promise<{ rev: number; value: unknown } | undefined>;
  onMessage: (fn: (m: BusMessage) => void) => void;
};

/** 会話の HTTP の口。失敗は reject で、理由を Error の message に入れる。 */
export type ConversationsLink = {
  list: () => Promise<Conversation[]>;
  start: (opts: StartOptions) => Promise<Conversation>;
  send: (id: string, msg: SendMessage) => Promise<Delivery>;
  page: (id: string, opts: PageOptions) => Promise<HistoryPage>;
  interrupt: (id: string) => Promise<void>;
  answer: (id: string, pendingId: string, answer: PendingAnswer) => Promise<void>;
  /** POST <id>/<op> の操作（command・compact・clear・fork・rewind・resume・stop・label）。答えの本文をそのまま返す。 */
  op: (id: string, op: string, body?: unknown) => Promise<unknown>;
  switchAccount: (id: string, account: string, opts: SwitchAccountOptions) => Promise<SwitchAccountResult>;
  accounts: () => Promise<Account[]>;
  addAccount: (opts: AddAccountOptions) => Promise<Account>;
  loginAccount: (id: string) => Promise<PtyInfo>;
  removeAccount: (id: string) => Promise<{ left: boolean }>;
  adopt: (id: string) => Promise<Conversation>;
  release: (id: string, to: 'terminal' | 'external') => Promise<void>;
};

/** コンテキストの口。close と reopen は、ホストがサーバーの状態を変えてから木の葉を片付けるか戻す。失敗は reject で、理由を Error の message に入れる。 */
export type ContextsLink = {
  list: () => Promise<ContextSummary[]>;
  read: (id: string) => Promise<Context>;
  doc: (id: string, ref: string) => Promise<ContextDoc>;
  close: (id: string) => Promise<void>;
  reopen: (id: string) => Promise<void>;
  update: (id: string, about: ContextAbout) => Promise<void>;
  updateDoc: (id: string, ref: string, change: ContextDocChange) => Promise<void>;
  /** 会話の仕事を次の会話へ渡す。前の会話が引き継ぎ書を書き終えてから解ける。 */
  handover: (conversation: string, opts: { note?: string }) => Promise<Handover>;
};

/** 会話の作業フォルダの差分の HTTP の口。読むだけで、アプリの ChangesHost と同じ形。 */
export type ChangesLink = ChangesHost;
export type ReviewsLink = Pick<ReviewsHost, 'answer'>;

/** この PC のフォルダの口。ホストのメインが fs で答え、アプリの FilesHost と同じ形。 */
export type FilesLink = FilesHost;

/** 開発のときだけ、ホストが作った版のアプリ。version が変わるたびに import し直す。 */
export type DevApp = { id: string; version: string; css: boolean };
/** reloadLimit は環境変数で決めたときだけ入る。無ければ設定の「デバッグ」の値を使う。 */
export type DevInfo = { apps: DevApp[]; reloadLimit?: number };
/** durun-os の端末の HTTP の口。出力は bus の資源 pty/<id> で届く。 */
export type PtyLink = {
  list: () => Promise<PtyInfo[]>;
  open: (opts: { conversation?: string; cwd?: string; cols: number; rows: number }) => Promise<PtyInfo>;
  write: (id: string, data: string) => Promise<void>;
  resize: (id: string, cols: number, rows: number) => Promise<void>;
  kill: (id: string) => Promise<void>;
};

/** 認証の仲介の窓口。値の権威と許可の確認はメインが持ち、画面は秘密を受け取らない。 */
export type AuthLink = {
  list: () => Promise<AuthSnapshot>;
  request: (app: { id: string; title: string }, provider: string, scope: string) => Promise<boolean>;
  fetch: (appId: string, provider: string, scope: string, req: BrokeredRequest) => Promise<BrokeredResponse>;
  setSecret: (provider: string, input: SecretInput) => Promise<void>;
  removeSecret: (provider: string) => Promise<void>;
  revoke: (grant: AuthGrant) => Promise<void>;
  onChange: (fn: (snapshot: AuthSnapshot) => void) => void;
};

/** ホストが画面に渡す窓口。Electron では preload が contextBridge で載せる。 */
export type ShellApi = {
  /** ホストが拾ったマウスの進む・戻る（Windows の app-command と、ブラウザペインの上のボタン）。paneId はペインの上で押されたときの葉。 */
  onMouseButton: (fn: (button: 'back' | 'forward', paneId?: string) => void) => void;
  boot: () => Promise<Boot>;
  dispatch: (action: LayoutAction) => void;
  onLayout: (fn: (doc: LayoutDoc, history: History) => void) => void;
  saveState: (leafId: string, version: number, value: unknown) => void;
  sessions: () => Promise<SessionLite[]>;
  /** 会話（持つセッション）。HTTP はホストが話し、一覧と履歴の差分は bus の資源で届く。 */
  conversations: ConversationsLink;
  /** コンテキスト。HTTP はホストが話し、差分は bus の資源で届く。 */
  contexts: ContextsLink;
  /** 差分。HTTP はホストが話す。 */
  changes: ChangesLink;
  /** 会話が頼んだレビューへの答え。HTTP はホストが話し、一覧は bus の資源で届く。 */
  reviews: ReviewsLink;
  /** この PC のフォルダ。ホストのメインが fs で読む。 */
  files: FilesLink;
  pty: PtyLink;
  bus: BusLink;
  auth: AuthLink;
  ready: () => void;
  reportSwitch: (ms: number) => void;
  /** 葉の休み方の内訳を知らせる。ホストは全部の窓の分を足して Metrics に載せる。 */
  reportLeaves: (counts: LeafCounts) => void;
  onMetrics: (fn: (m: Metrics) => void) => void;
  onServer: (fn: (s: ServerStatus) => void) => void;
  /** 葉の印（作業中・答え待ち・見ていない知らせ）と要対応の会話。決めるのはメインで、画面は描くだけ。 */
  attention: {
    get: () => Promise<AttentionView>;
    on: (fn: (v: AttentionView) => void) => void;
    /** 会話の葉を前に出す。無ければ開く。 */
    reveal: (conversation: string) => void;
    /** 要対応の葉を前に出す。無ければ開く。 */
    openInbox: () => void;
  };
  /** ほかの窓の画面が保存した葉の値。葉が窓を移っても、前の中身で開くため。 */
  onState: (fn: (leafId: string, version: number, value: unknown) => void) => void;
  /** 設定。値の権威はメインが持ち、変わったら全部の窓の画面へ配る。 */
  settings: {
    /** 画面が載せたアプリの項目をメインへ知らせる。メインはこれとシステムの項目を合わせて、書く値を検証する。 */
    declare: (apps: Pick<AppManifest, 'id' | 'settings'>[]) => void;
    set: (key: string, value: SettingValue) => void;
    reset: (key: string) => void;
    /** 画像をメインへ渡して保存させ、その項目の値にする。受け付けなければ偽。 */
    setImage: (key: string, type: string, bytes: ArrayBuffer) => Promise<boolean>;
    /** URL の画像をメインに取らせて保存させる。取れなければ偽。 */
    setImageUrl: (key: string, url: string) => Promise<boolean>;
    onChange: (fn: (doc: SettingsDoc) => void) => void;
  };
  /** 割り当ての上書き。値の権威はメインが持ち、書いたら全部の窓の画面へ配る。 */
  bindings: {
    set: (list: Binding[]) => void;
    onChange: (fn: (list: Binding[]) => void) => void;
  };
  /** 機器の入力と、機器へ返す状態。取り込みは、待つ画面が learn(true) を送り、MIDI と OSC を受けるホストの窓の画面が got で返す。 */
  devices: {
    learn: (on: boolean) => void;
    got: (input: InputSpec) => void;
    /** ホストの窓の画面だけに届く。真の間は、機器の入力でコマンドを呼ばずに got へ渡す。 */
    onWaiting: (fn: (on: boolean) => void) => void;
    onInput: (fn: (input: InputSpec) => void) => void;
    /** 外へ出した窓の画面が、自分の葉が受けるコマンドの状態を知らせる。ホストの窓の画面が onOuterStates で受けて機器へ返す。 */
    outerStates: (rows: AppStateRow[]) => void;
    onOuterStates: (fn: (rows: AppStateRow[]) => void) => void;
    /** 割り当てた OSC のアドレスへ送り返す値の全量。 */
    oscStates: (states: OscState[]) => void;
  };
  /** 外へ出した窓を動かす。x と y はポインタの画面の座標、ox と oy は窓の中で掴んだ位置。 */
  win: {
    /** plain が真なら、ほかの外の窓への組み込みとホストへの戻しを見せず、そのまま動かす。 */
    drag: (id: string, x: number, y: number, ox: number, oy: number, plain?: boolean) => void;
    /** 離した。ほかの外の窓の上ならペインかタブとして入り、ホストの窓の上ならホストへ戻る。plain なら動かすだけ。 */
    drop: (id: string, x: number, y: number, ox: number, oy: number, plain?: boolean) => void;
    op: (id: string, op: 'minimize' | 'maximize') => void;
    /** 外の窓がドラッグされてきたとき、この窓のどこに入るか。undefined で消す。 */
    onHint: (fn: (zone: Zone | undefined) => void) => void;
    /** ホストの窓の上へ外の窓の見出しがドラッグされてきた。行き先はホストの画面が決める。undefined で離れた。 */
    onOuterDrag: (fn: (d: OuterDrag | undefined) => void) => void;
  };
  /** エージェントが MCP で呼ぶアプリのコマンドと、機器の入力。メインが窓の画面へ 1 つずつ渡す。 */
  commands: {
    /** 載せたアプリとそのコマンドを、ホストを通してサーバーへ知らせる。サーバーはこれで命令の表と help を作る。 */
    declare: (apps: Pick<AppManifest, 'id' | 'title' | 'commands'>[]) => void;
    /** ホストの窓に受ける葉が無かった機器の入力を、外へ出した窓へ順に回す。外の窓が無ければ undefined。 */
    relay: (command: string, args: Record<string, unknown>, device: NonNullable<AgentCommandCall['device']>) => Promise<CommandOutcome | undefined>;
    /** command は「<アプリの id>.<id>」。fn の答えを、ホストがサーバーへ返す。 */
    onCall: (fn: (call: AgentCommandCall) => CommandOutcome) => void;
  };
  /** エージェントの操作を人間に確かめる。ホストの窓の画面だけが受ける。onExpire は、待ちきれずに取り下げた確認の id。 */
  confirm: {
    onAsk: (fn: (id: string, text: string) => Promise<ConfirmAnswer>) => void;
    onExpire: (fn: (id: string) => void) => void;
  };
  /** アプリの差し替え。info は開発のときだけ値を返す。 */
  dev: {
    info: () => Promise<DevInfo | undefined>;
    onAppBuilt: (fn: (app: DevApp) => void) => void;
    /** 画面（レンダラー）を作り直す。古い版のモジュールがメモリに溜まったとき、保存値を書いてから呼ぶ。 */
    recycle: () => void;
  };
  pane: {
    place: (paneId: string, rect: Rect) => void;
    /** 画像に替えて隠す。重なりやドラッグの間に使う（VS Code の方式）。 */
    freeze: (paneId: string) => Promise<string>;
    navigate: (paneId: string, url: string) => void;
    history: (paneId: string, op: 'back' | 'forward' | 'reload') => void;
    lend: (paneId: string, sessionId: string, sessionName: string, minutes: number) => void;
    revoke: (paneId: string) => void;
    /** ビューを閉じて URL だけ残す。貸している間は閉じず、false を返す。 */
    suspend: (paneId: string) => Promise<boolean>;
    /** 閉じたビューを url から開き直す。開いていれば何もしない。 */
    resume: (paneId: string, url: string) => void;
    onView: (fn: (v: PaneView) => void) => void;
    /** 画像に替えている間に、ペインの中身が変わって撮り直した画像が届く。 */
    onImage: (fn: (paneId: string, dataUrl: string) => void) => void;
    /** 今の状態を onView に流し直してもらう。葉を開き直したときに使う。 */
    hello: (paneId: string) => void;
  };
};

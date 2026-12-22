// セッション（Claude Code との会話）の契約。アプリは ctx.host.sessions だけを見て、Claude Code の形式を知らない。
// サーバーと claude-link もこの型を読む（型だけ）。設計は docs/session-sdk.md。
import type { ContextId } from './contexts.ts';

/** 購読をやめる関数。画面を作り直すたびに購読するときは、後始末で呼ぶ。呼ばなければ、葉を閉じるときにシステムが外す。 */
export type Unwatch = () => void;

/** 差分の受け手。差分は版が 1 つずつ続くときだけ届き、飛んだら全量が snapshot で届く。 */
export type ResourceWatcher<V, P> = {
  snapshot: (value: V, rev: number) => void;
  delta: (patch: P, rev: number) => void;
};

/** durun-os が振る会話の id。Claude Code の session id が変わっても変わらない。 */
export type ConversationId = string;
export type ItemId = string;
export type ConversationState = 'starting' | 'idle' | 'working' | 'waiting' | 'stopped' | 'failed' | 'unknown';
/** 会話を一覧とアーカイブとゴミ箱の間で移す操作と、ゴミ箱から消す破棄。 */
export type PlaceOp = 'archive' | 'trash' | 'restore' | 'discard';
export type Op = 'send' | 'command' | 'answer' | 'interrupt' | 'compact' | 'clear' | 'fork' | 'rewind' | 'resume' | 'adopt' | 'release' | 'switchAccount' | 'setModel' | 'handover' | PlaceOp;
/** その会話に今できること。できないときは理由を持つ。 */
export type Can = Record<Op, true | { no: string }>;

/** アカウントの id。既定のアカウント（端末のいつものログイン）は 'default'。 */
export type AccountId = string;
/** Claude Code に聞いた身元。見分けるキーは email と organization の組。 */
export type AccountIdentity = { email?: string; organization?: string; plan?: string; seenAt: number };
/** 起動した claude から届いた身元。まだアカウントの身元として覚えていないので、見た時刻は持たない。 */
export type SeenIdentity = Omit<AccountIdentity, 'seenAt'>;
/** ストリームに出た上限の知らせ。動いていないアカウントは最後に見た値。resetsAt は epoch ms。 */
export type AccountLimit = { state: 'ok' | 'warning' | 'reached'; utilization?: number; resetsAt?: number; kind?: string; seenAt: number };
/** 使用量を持つ上限の区分。5 時間と 7 日。 */
export type UsageWindowName = 'fiveHour' | 'sevenDay';
/**
 * 区分ごとに最後に聞けた使用量。utilization は使った割合（1 が上限で、超えることもある）、resetsAt は epoch ms。
 * 聞けていない値は持たない。seenAt は、utilization があればそれを聞いた時刻。
 */
export type UsageWindow = { utilization?: number; resetsAt?: number; reached?: true; seenAt: number };
/** durun-os が持つアカウントの表の 1 行。トークンも置き場所のパスも持たない。 */
export type Account = {
  id: AccountId;
  label: string;
  /** default は環境変数を渡さない。profile は durun-os の置き場所を指す。apiKey は保管庫の API キーを渡す。 */
  kind: 'default' | 'profile' | 'apiKey';
  /** 仕事・個人などの区分。区分をまたぐ切り替えは人間に確かめる。 */
  group?: string;
  identity?: AccountIdentity;
  limit?: AccountLimit;
  /** 上限の知らせが届いた区分だけを持つ。起動せずに覚えた値を返すので、古いことがある。 */
  usage?: Partial<Record<UsageWindowName, UsageWindow>>;
  /** profile のログインの進み具合。その後の会話で身元が分かれば付かない。durun-os は認証情報を読まないので、成否は会話を始めるまで分からない。 */
  login?: AccountLogin;
};
/** needed はログインの端末をまだ開いていない、open は開いている、unchecked は開いた後に会話で身元を聞けていない。 */
export type AccountLogin = 'needed' | 'open' | 'unchecked';
export type AccountsPatch = { upsert: Account[]; remove: AccountId[] };
export type AddAccountOptions = { label: string; kind: 'profile'; group?: string };
/** confirm は人間が確かめたこと。身元を確かめたときは、人間が見た身元を identity に渡す。今届いている身元と違えば断る。 */
export type SwitchAccountOptions = { confirm?: boolean; identity?: SeenIdentity };
/** 別のアカウントで続けた結果。confirm が付いていれば、人間に確かめてから confirm: true で呼び直す。 */
export type SwitchAccountResult = { ok: true } | { ok: false; reason: string; confirm?: 'crossGroup' | 'identity' };

/** 人間の答えを待っているもの。照合のキーは toolUseId の 1 つだけ。中身は単位 C で決める。 */
export type Question = { question: string; /** タブの見出しに使う短い名詞。 */ header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean };
export type Pending = { id: string; kind: 'permission'; tool: string; input: unknown } | { id: string; kind: 'question'; questions: Question[] };
export type PendingAnswer = { kind: 'permission'; allow: boolean; message?: string } | { kind: 'question'; answers: Record<string, string> };

/** byEvent はフックの種類ごとの、来るはずだった数と来た数。 */
export type HookCount = { expected: number; received: number; failed: number; lastAt?: number; lastError?: string };
export type HookHealth = { state: 'ok' | 'degraded' | 'silent' | 'off'; byEvent: Record<string, HookCount> };
export type HookEvent = { conversation: ConversationId; name: string; at: number; payload: unknown; from: 'callback' | 'stream' | 'http' };

/** 会話の会話ログに今書いてよいプロセス。sdk は持つセッション、terminal は durun-os の端末の TUI、none は止まっている。 */
export type Writer = 'sdk' | 'terminal' | 'none';

/** コンテキストウィンドウの使用量（トークン）。size は自動 compact が走る位置で、残量（自動 compact までの残り）は size から used を引いた値。 */
export type ContextWindow = { used: number; size: number };

/** 一覧の外の置き場所。archive は一覧から外しただけ、trash は破棄を待つ。どちらも戻せる。 */
export type ConversationPlace = 'archive' | 'trash';

/** picked は指定したモデル（opus などの別名かモデル名）で、無ければ Claude Code の既定。used は最後のターンが実際に使ったモデル名で、まだ分からなければ持たない。 */
export type ConversationModel = { picked?: string; used?: string };

export type Conversation = {
  id: ConversationId;
  ownership: 'owned' | 'observed';
  state: ConversationState;
  /** 書き手。durun-os が見ていない端末や OS の端末で動いているときは none。 */
  writer: Writer;
  /** durun-os の端末で続けているときの端末の id。 */
  terminal?: string;
  /** 今の Claude Code の session id。同定には使わず、表示と「端末で続ける」に使う。 */
  claudeSessionId: string;
  cwd: string;
  title: string;
  /** 元の会話と、その中の項目。fork と、別の会話として切り出した rewind では分かれた項目、引き継ぎでは前の会話の最後の項目（無ければ空文字）。 */
  origin?: { conversation: ConversationId; at: ItemId; kind: 'fork' | 'rewind' | 'handover' };
  /** 利用者とアプリが付けた情報。キーは「アプリの id.名前」。 */
  labels: Record<string, string>;
  pending: Pending[];
  can: Can;
  hooks: HookHealth;
  /** 今使っているアカウント。resume は最後に使ったアカウントで起動する。 */
  account: AccountId;
  /** アカウントの覚えている身元と違う、届いた身元。付いている間は送信を待たせる。人間が確かめるか、アカウントを替えると外れる。 */
  unverifiedIdentity?: SeenIdentity;
  /** 属するコンテキスト。会話の表にある会話は必ず 1 つに属し、見るだけの会話は引き取るまで持たない。 */
  context?: ContextId;
  /** 最後の応答の時点の使用量。動いている持つセッションだけが持つ。まだ応答が無い、compact の直後、自動 compact を切っているときは持たない。 */
  contextWindow?: ContextWindow;
  /** どちらも分からなければ持たない。 */
  model?: ConversationModel;
  /** アーカイブかゴミ箱にあるときだけ付く。その間は止まっていて、読むことと戻すことのほかはできない。 */
  place?: ConversationPlace;
  /** 止まった理由など、state だけでは伝わらないこと。 */
  reason?: string;
  /** 届かなかったことを人間がまだ片付けていない送信。古い順。 */
  undelivered?: Undelivered[];
  updatedAt: number;
};

/** 届かなかった送信。reason は起動の失敗などの、流せなかった理由。 */
export type Undelivered = { clientId: string; reason: string };

/** 項目の中身。Claude Code の content block を、アプリが描ける形に写したもの。 */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'toolUse'; id: string; name: string; input: unknown }
  | { type: 'toolResult'; toolUseId: string; text: string; isError?: boolean }
  /** 発言に添えた画像かファイル。中身は持たない。画像の名前は会話ログに残らないので持たない。 */
  | { type: 'attachment'; mediaType: string; name?: string }
  | { type: 'unknown'; label: string };

/** 発言に添えるもの。data は中身の base64。mediaType は画像（PNG・JPEG・GIF・WebP）、application/pdf、text/plain（UTF-8）のどれか。 */
export type Attachment = { name: string; mediaType: string; data: string };
export type Sender = { kind: 'human' | 'app' | 'agent' | 'workflow'; id?: string };

export type Item = {
  id: ItemId;
  /** 表示している枝の中の通し番号。ページ送りの位置に使う。 */
  seq: number;
  kind: 'user' | 'assistant' | 'tool' | 'compact' | 'clear' | 'notice' | 'account' | 'unknown';
  at: number;
  sender?: Sender;
  parts: Part[];
  subagent?: string;
  /** 書き途中。確定すると同じ id で draft の無い項目が届く。 */
  draft?: boolean;
  /** この項目から分かれた別の枝の数。 */
  branches?: number;
};

export type HistoryPage = { items: Item[]; hasMore: boolean; rev: number };
export type HistoryPatch = { append?: Item[]; update?: Item[]; remove?: ItemId[] };
export type ConversationsPatch = { upsert: Conversation[]; remove: ConversationId[] };
/** まだ流していない送信の中身と、人間ができること。できないときは理由を持つ。 */
export type UnsentDelivery = { text: string; sender: Sender; files?: { name: string; mediaType: string }[]; can: Record<'edit' | 'cancel', true | { no: string }> };
/** unsent は queued と held の間だけ付く。cancelled は、流す前に人間が取り消したもの。 */
/** 届かなかった送信の、送り直すための中身。添付は失敗で捨てるので、名前だけが残る。消した送信には付かない。 */
export type FailedDelivery = { text: string; sender: Sender; files?: string[] };
export type Delivery = { clientId: string; state: 'queued' | 'held' | 'writing' | 'accepted' | 'recorded' | 'failed' | 'cancelled'; reason?: string; item?: ItemId; unsent?: UnsentDelivery; failed?: FailedDelivery };
/** 送信の状態の変わったものだけを、clientId ごとに置き換える差分。 */
export type DeliveriesPatch = { upsert: Delivery[] };

/** バスの資源の名前。一覧は conversations、履歴は conversation/<id>。 */
export type ConversationsResource = 'conversations';
export type ConversationResource = `conversation/${ConversationId}`;

export type StartOptions = { cwd: string; prompt?: string; model?: string; permissionMode?: string; account?: AccountId };
export type SendMessage = { clientId: string; text: string; attachments?: Attachment[] };
export type PageOptions = { before?: number; limit?: number; leaf?: ItemId };
/** 会話で使えるスラッシュコマンド。スキルも含む。name は先頭の / を除いた名前で、aliases は同じコマンドの別名。 */
export type Command = { name: string; description: string; argumentHint?: string; aliases?: string[] };

/** capability sessions。読むだけで、claude を起動しない。 */
export type SessionsHost = {
  list: () => Promise<Conversation[]>;
  watch: (w: ResourceWatcher<Conversation[], ConversationsPatch>) => Unwatch;
  history: {
    /** before を省くと末尾の 1 ページ。leaf を渡すと別の枝を読む。 */
    page: (id: ConversationId, opts?: PageOptions) => Promise<HistoryPage>;
    watch: (id: ConversationId, w: ResourceWatcher<HistoryPage, HistoryPatch>) => Unwatch;
    branches: (id: ConversationId, at: ItemId) => Promise<{ leaf: ItemId; preview: string; at: number }[]>;
  };
  /** 起きたフックを受ける。受けるだけで、Claude Code の動きは変えない。 */
  hooks: { on: (name: string, fn: (e: HookEvent) => void) => void };
  /** キー「session-chat.title」は人間が付けた題名で、会話の title に出る。消すと Claude Code の題名に戻る。 */
  label: (id: ConversationId, key: string, value: string | undefined) => Promise<void>;
  /** アカウントの表。身元と上限は起動のついでに覚えた値で、読むために起動しない。 */
  accounts: { list: () => Promise<Account[]>; watch: (w: ResourceWatcher<Account[], AccountsPatch>) => Unwatch };
};

/** durun-os の端末。プロセスはサーバーが持ち、葉を閉じても生きている。 */
export type PtyInfo = { id: string; title: string; conversation?: ConversationId; cwd: string; alive: boolean; exitCode?: number };
export type PtyListener = {
  data: (chunk: string) => void;
  exit: (code: number) => void;
  /** 続きを渡せず、覚えている末尾から流し直す直前に呼ぶ。端末の画面を消してから受け直す。 */
  reset?: () => void;
};

/** capability pty。宣言できるのは端末のアプリだけ（任意のコマンドを実行できるため）。 */
export type PtyHost = {
  list: () => Promise<PtyInfo[]>;
  /** conversation を渡すと、その会話を端末で続ける。省くとシェルを開く。 */
  open: (opts: { conversation?: ConversationId; cwd?: string; cols: number; rows: number }) => Promise<PtyInfo>;
  /** 覚えている出力の末尾を先に流し、続きを渡す。 */
  attach: (id: string, on: PtyListener) => Unwatch;
  write: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => void;
  /** 動いていれば止め、止まっていれば一覧から外す。 */
  kill: (id: string) => Promise<void>;
};

/** capability sessions.control。起動を伴う操作はこちらにだけ置く。 */
export type SessionsControl = {
  start: (opts: StartOptions) => Promise<Conversation>;
  /** ユーザーの発言として送る。添付があれば text は空でもよい。clientId は送り手が振り、同じ clientId の再送は 1 回として扱う。 */
  send: (id: ConversationId, msg: SendMessage) => Promise<Delivery>;
  onDelivery: (id: ConversationId, fn: (d: Delivery) => void) => Unwatch;
  /** まだ流していない送信の本文を直す・取り消す。もう流していれば、理由を message に入れて reject する。 */
  editDelivery: (id: ConversationId, clientId: string, text: string) => Promise<Delivery>;
  cancelDelivery: (id: ConversationId, clientId: string) => Promise<Delivery>;
  /** その会話か、同じ作業フォルダの会話が起動したときに覚えた一覧を返し、起動しない。まだ覚えていなければ空。 */
  commands: (id: ConversationId) => Promise<Command[]>;
  command: (id: ConversationId, name: string, args?: string) => Promise<Delivery>;
  answer: (id: ConversationId, pendingId: string, answer: PendingAnswer) => Promise<void>;
  interrupt: (id: ConversationId) => Promise<void>;
  /** compact と clear は送信の列に載せた時点で解ける。終わりは一覧の状態と履歴の区切りの項目で分かる。 */
  compact: (id: ConversationId, instructions?: string) => Promise<void>;
  clear: (id: ConversationId) => Promise<void>;
  /** 起動せずに新しい会話を作り、stopped で返す。at を省くと今の枝の最後の項目まで。 */
  fork: (id: ConversationId, opts?: { at?: ItemId }) => Promise<Conversation>;
  /**
   * to は戻る先の発言で、その発言の直前までを残す。files が真なら、その発言を送った時点のファイルにも戻す。
   * as が fork なら元の会話を残して別の会話にする。できなければ、理由を message に入れて reject する。
   */
  rewind: (id: ConversationId, opts: { to: ItemId; files: boolean; as: 'inPlace' | 'fork' }) => Promise<Conversation>;
  resume: (id: ConversationId) => Promise<void>;
  stop: (id: ConversationId) => Promise<void>;
  /** 一覧から外してアーカイブかゴミ箱に置く。動いていればプロセスを止める。会話も会話ログも残り、restore で元の場所に戻る。 */
  archive: (id: ConversationId) => Promise<void>;
  trash: (id: ConversationId) => Promise<void>;
  restore: (id: ConversationId) => Promise<void>;
  /** ゴミ箱の会話を、durun-os の表から消す。戻せないので、人間に確かめてから confirm を渡す。Claude Code の会話ログは消さない。 */
  discard: (id: ConversationId, opts: { confirm: true }) => Promise<void>;
  /** 見るだけのセッションを引き取る。release は逆向きで、durun-os の端末か OS の端末で続ける。 */
  adopt: (id: ConversationId) => Promise<Conversation>;
  release: (id: ConversationId, opts: { to: 'terminal' | 'external' }) => Promise<void>;
  /** 次の応答から使うモデルを替える。空文字で Claude Code の既定に戻す。止まっていれば起動せず、次の起動で使う。 */
  setModel: (id: ConversationId, model: string) => Promise<void>;
  setPermissionMode: (id: ConversationId, mode: string) => Promise<void>;
  /**
   * 別のアカウントで続ける。人間の操作でだけ呼ぶ。止まり終えてから、同じ id を別のアカウントで resume する。
   * 今のアカウントを confirm 付きで渡すと、届いた身元をそのアカウントの身元として覚え直し、待たせている送信を流す。
   */
  switchAccount: (id: ConversationId, account: AccountId, opts?: SwitchAccountOptions) => Promise<SwitchAccountResult>;
  /** profile を足すと置き場所を作る。サインインは loginAccount の端末で人間がする。読む口の accounts と名前を分け、重ねたときに消し合わない。 */
  addAccount: (opts: AddAccountOptions) => Promise<Account>;
  /**
   * 人間の操作でだけ呼ぶ。そのアカウントの置き場所を指した対話の claude を durun-os の端末で開く。人間がそこで /login か /logout をする。
   * もう開いていれば、その端末を返す。開いている間は、そのアカウントで会話を起動せず、送信を待たせる。
   */
  loginAccount: (id: AccountId) => Promise<PtyInfo>;
  /** 一覧から外す。使っている会話があれば reject する。置き場所に認証情報が残っていれば消さず、left を真にする。 */
  removeAccount: (id: AccountId) => Promise<{ left: boolean }>;
};

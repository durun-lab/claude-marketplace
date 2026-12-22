// サーバーとホスト（Electron のメイン）の間の約束。ホストは型と定数だけを読む。
import type { AuthGrant, BrokeredRequest, Intent } from '@durun-os/sdk';

export const TOKEN_HEADER = 'x-durun-token';
/** /mcp/<会話の id> の呼び手が、その会話のプロセスだと示すトークン。 */
export const CONVERSATION_TOKEN_HEADER = 'x-durun-conversation-token';
export const TOKEN_FILE_NAME = 'native-token';

export const PATHS = {
  events: '/api/host/events',
  leases: '/api/host/leases',
  reply: '/api/host/reply/',
  sessions: '/api/host/sessions',
  commands: '/api/host/commands',
  /** 本文は { port }。0 で OSC の受信を閉じる。 */
  osc: '/api/host/osc',
  /** 本文は { to: 'ホスト:ポート', states: { address, value }[] }。割り当てた OSC のアドレスへ送り返す状態の全量で、to が空なら送らない。 */
  oscStates: '/api/host/osc/states',
  /** 本文は ContextLimits。 */
  contextLimits: '/api/host/context-limits',
  /** 本文は { conversation }、返すのは { token }。会話の代わりに /mcp/<会話の id> を呼ぶ道具（scripts/agentConversation.mjs）が使う。 */
  mcpToken: '/api/host/mcp-token',
} as const;

/** 会話が context start で会話を足すときの上限。maxDepth は足せる深さ、maxRunning はコンテキストで同時に動く会話の数。 */
export type ContextLimits = { maxDepth: number; maxRunning: number };

export const AUTH_PATHS = {
  /** POST。メインが持つ秘密と許可の全量を置き換える。サーバーはメモリにだけ持つ。 */
  state: '/api/host/auth/state',
  /** POST。本文は AuthFetchBody。 */
  fetch: '/api/host/auth/fetch',
} as const;

export type PaneLease = { paneId: string; sessionId: string; expiresAt: number; url: string; title: string };
export type PaneMethod = 'snapshot' | 'navigate' | 'click' | 'type' | 'scroll' | 'screenshot';
/** 貸したペインの操作。 */
export type PaneCall = { type: 'pane'; id: string; paneId: string; sessionId: string; method: PaneMethod; params: Record<string, unknown> };
/** アプリのコマンド。command は「<アプリの id>.<id>」。ホストは画面へ渡し、画面のシステム層が起きている葉へ届ける。 */
export type CommandCall = { type: 'command'; id: string; sessionId: string; command: string; args: Record<string, unknown> };
/** 窓を動かす操作の呼び手。会話と、その会話のコンテキスト。 */
export type OsActor = { conversation: string; context: string };
/** OS 全体の問いと操作。ホストのメインが木から答え、してよい操作かも木を見て決める。 */
export type OsCall = { type: 'os'; id: string; sessionId: string } & ({ method: 'windows' } | { method: 'close'; leaf: string; actor: OsActor } | { method: 'switch-desktop'; desktop: string; actor: OsActor });
/** 会話が出した Intent で葉を開く。ホストのメインが、Intent の context と同じコンテキストの葉の隣に開き、by の会話を出す葉を先にする。behind は、浮かせるときに今の窓の奥へ置く。 */
export type OpenCall = { type: 'open'; id: string; intent: Intent; by?: string; behind?: boolean };
/** サーバーからホストへ送る、エージェントの呼び出し。ホストは同じ id で reply へ答えを POST する。 */
export type HostCall = PaneCall | CommandCall | OsCall | OpenCall;
export type HostReply = { text?: string; image?: string; error?: string };
export type PaneReply = HostReply;

/** アプリがマニフェストに宣言したコマンド。sdk の CommandDecl のうち、サーバーが命令の表と help に使う分。 */
export type CommandSpec = {
  id: string;
  title: string;
  args: readonly { name: string; type: 'number' | 'string' | 'boolean'; range?: readonly [number, number]; enum?: readonly string[]; optional?: boolean }[];
  confirm?: boolean;
};
/** 画面に載っているアプリ。コマンドを持たないアプリも含める。 */
export type AppCommands = { id: string; title: string; commands?: readonly CommandSpec[] };
export type LiveSession = { id: string; name: string; status: string };

// ─── アプリをまたぐイベントと、資源の差分 ─────────────────────────────────────

export const BUS_PATHS = {
  stream: '/api/host/bus',
  apps: '/api/host/bus/apps',
  awake: '/api/host/bus/awake',
  emit: '/api/host/bus/emit',
  resource: '/api/host/resources/',
} as const;

/** アプリがマニフェストに宣言したイベント。 */
export type AppEvents = { id: string; emits: string[]; subscribes: string[] };

/** 画面へ流す 1 件。event は通知だけで保存しない。delta と reset は資源の版をたどる。 */
export type BusMessage =
  /** サーバーを起こした回の印。変わったら、手元の版はすべて捨てて取り直す。 */
  | { kind: 'hello'; epoch: string }
  /** to は、受け取るアプリの id。休んでいるアプリは含めない。 */
  | { kind: 'event'; name: string; source: string; resource?: string; rev?: number; to: string[] }
  | { kind: 'delta'; resource: string; from: number; to: number; patch: unknown }
  /** 続きを渡せない。全量を取り直す。 */
  | { kind: 'reset'; resource: string; rev: number }
  /** OSC で届いた入力。保存せず、いまつながっている画面へだけ流す。 */
  | { kind: 'osc'; address: string; value: number };

export type ResourceSnapshot<V = unknown> = { rev: number; value: V };

/** 再接続のとき、画面が手元に持つ版。epoch が違えば、サーバーは全資源を reset で返す。 */
export type BusSince = { epoch: string; revs: Record<string, number> };

/** sessions 資源の差分。 */
export type SessionsPatch = { upsert: LiveSession[]; remove: string[] };

// ─── durun-os の端末 ─────────────────────────────────────────────

export const PTY_PATHS = {
  /** GET で一覧、POST で開く（本文は { conversation?, cwd?, cols, rows }）。 */
  root: '/api/host/ptys',
  /** <id>/write（{ data }）、<id>/resize（{ cols, rows }）、<id>/kill の頭。どれも POST。 */
  prefix: '/api/host/ptys/',
} as const;

/** 資源 pty/<id> の全量。output は覚えている出力の末尾。 */
export type PtySnapshot = { output: string; alive: boolean; exitCode?: number };
/** 資源 pty/<id> の差分。出力の続きか、終わり。 */
export type PtyPatch = { data?: string; exit?: number };

// ─── 会話（持つセッション） ─────────────────────────────────────────────
// 型は sdk の sessions.ts が持つ。ここは道の名前と、ホストが起動する OS の端末の中身だけ。

/** OS の端末を開く起動の中身。サーバー（claude-link の platform）が組み立て、前面にいるホストが起動する。 */
export type { OsTerminalLaunch } from '@durun-os/claude-link/platform';

export const CONVERSATION_PATHS = {
  /** GET で一覧、POST で始める（本文は StartOptions）。 */
  root: '/api/host/conversations',
  /**
   * <id>/history（GET、?before=&limit=）と、POST の <id>/send・answer・interrupt・command・compact・clear・fork・rewind・resume・stop・label・edit-delivery（本文は { clientId, text }）・cancel-delivery（本文は { clientId }）・archive・trash・restore・discard（本文は { confirm: true }）・adopt・release（本文は { to }）・account・handover（本文は { note? }、返すのは Handover。引き継ぎ書を書かせるので 1 ターンかかる）の頭。
   * release に launcher: 'caller' を添えると、サーバーは OS の端末を開かず { launch: OsTerminalLaunch } を返す。起動できなければ <id>/release-abort で戻す。
   */
  prefix: '/api/host/conversations/',
} as const;

/** POST <id>/<op> で呼ぶ操作のうち、ホストが 1 つの口（conversations:op）で中継するもの。adopt・release・account・handover は専用の口を通す。 */
export const CONVERSATION_OPS = ['command', 'commands', 'set-model', 'compact', 'clear', 'fork', 'rewind', 'resume', 'stop', 'label', 'edit-delivery', 'cancel-delivery', 'archive', 'trash', 'restore', 'discard'] as const;
/** handover の答えを待つ上限。前の会話が引き継ぎ書を書くのをサーバーが待つ時間より長くする。 */
export const HANDOVER_TIMEOUT_MS = 240_000;
export type ConversationOp = (typeof CONVERSATION_OPS)[number];
// ─── 認証の仲介 ─────────────────────────────────────────────────────────

/** メインが復号してサーバーへ渡す秘密。サーバーはディスクに書かない。 */
export type BrokerSecret = { provider: string; origins: string[]; header: string; prefix: string; value: string };
export type AuthState = { secrets: BrokerSecret[]; grants: AuthGrant[] };
/** 仲介の要求。app はメインが画面から受けた値で、許可の照合に使う。 */
export type AuthFetchBody = BrokeredRequest & { app: string; provider: string; scope: string };

/** 送り先として登録できるのは https のオリジンだけ。パスや問い合わせは持たせない。サーバーの照合とメインの登録検証が同じ判定を使う。 */
export const normalizeOrigin = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const u = URL.parse(raw);
  return u && u.protocol === 'https:' && u.origin === raw.replace(/\/$/, '') ? u.origin : undefined;
};

/**
 * コンテキスト。GET で一覧（ContextSummary[]）、GET <id> で中身（Context）、GET <id>/docs/<資料の id> で資料の本文（ContextDoc）。差分は資源 contexts と context/<id>。
 * POST <id>/close と <id>/reopen は状態だけを変え、変えた後の ContextSummary を返す。窓を片付けて戻すのはホスト。
 * POST <id>/update（本文は ContextAbout）は名前と目的を変え、変えた後の ContextSummary を返す。断る理由は error に入れて 400。
 * POST <id>/docs/<資料の id>/update（本文は ContextDocChange）は資料の題名・隠す・順を変え、変えた後の ContextRef を返す。
 */
export const CONTEXT_PATHS = {
  root: '/api/host/contexts',
  prefix: '/api/host/contexts/',
} as const;
export const CONTEXT_OPS = ['close', 'reopen'] as const;
export type ContextOp = (typeof CONTEXT_OPS)[number];

/** 会話が頼んだ差分のレビュー。一覧と差分は資源 reviews。POST <頼みの id>/answer（本文は SendMessage）で会話へ答えを届け、頼みを消す。 */
export const REVIEW_PATHS = {
  prefix: '/api/host/reviews/',
} as const;

/** 会話の作業フォルダの差分。GET <会話の id>?base=head|branch|<コミットの id>..<コミットの id> で一覧（ChangeSet）、GET <会話の id>/file?base=…&path=… で 1 ファイルの差分（FileDiff）。 */
export const CHANGES_PATHS = {
  prefix: '/api/host/changes/',
} as const;

/** アカウントの表。GET で一覧、POST で足す（本文は AddAccountOptions）、POST <id>/remove で外す（答えは { left }）、POST <id>/login でログインの端末を開く（答えは PtyInfo）。会話の切り替えは conversations/<id>/account。 */
export const ACCOUNT_PATHS = {
  root: '/api/host/accounts',
  prefix: '/api/host/accounts/',
} as const;

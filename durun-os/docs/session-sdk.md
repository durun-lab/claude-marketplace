# セッションの sdk の設計

Claude Code との中継を sdk に集める設計。複数のアカウントの使い分けと、durun-os の端末も含める。アプリは `@durun-os/sdk` の型と `ctx.host.sessions` だけを見る。セッションのチャット（`apps/session-chat`）もその利用者の 1 つとして書く。材料は `session-sdk-session-sdk-lessons.md`（durun-dashboard の課題）と `session-sdk-surfaces.md`（つなぐ手段の事実）。この文書で「不変条件 n」と書くのは `session-sdk-session-sdk-lessons.md` の末尾の番号を指す。

## 中心の判断

セッションを 2 種類に分け、できることを種類ごとに決める。

| 種類 | 何か | 入出力 | できること |
|---|---|---|---|
| 持つセッション | durun-os が Agent SDK の `query()`（中身は stream-json）で起動したもの | durun-os が握る | 発言、スラッシュコマンド、権限と質問への答え、割り込み、compact、clear、rewind、fork、resume、モデルの切り替え、フック |
| 見るだけのセッション | 人間が端末で起動した対話、`--bg`、ほかの道具が起動したもの | Claude Code と端末が握る | 一覧、状態、履歴の読み。止まっていれば「引き取る」 |

- 求められていること 3（ユーザーの発言）と 4（compact などの全部）を満たす経路は、持つセッションだけにする。公開された手段のうち、ユーザーの発言とスラッシュコマンドと権限の答えの 3 つが揃うのは Agent SDK（stream-json）だけだからである。
- 端末で動いている対話には、ユーザーの発言として外から入れる公開の手段が無い。**できない**と決め、画面でも送信欄を出さない。受信ソケットは「別セッションからの発言」になり、権限の答えにもスラッシュコマンドにもならないので、発言の経路としては使わない。
- 端末のセッションを durun-os から操作したいときは「引き取る」。プロセスが止まり終えたことを確かめてから、同じ id を `resume` して持つセッションにする。動いたままの引き取りは断る（同じ会話ログに 2 つのプロセスが書くと、行は欠けないが会話が 2 つの枝に分かれ、片方の続きが最新の枝から外れるため。実物で確かめた）。逆向きは「端末で続ける」。持つセッションのプロセスを止め、止まり終えてから、durun-os の端末で `claude --resume <id>` を起動する（「durun-os の端末」の節）。
- `--bg` と supervisor は使わない。裏で生かす役は durun-os のサーバーが持つ。supervisor の制御ソケット、`control.key`、`pipe.key`、peerToken、`roster.json` には触らない。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| VS Code 拡張 | 自分で起動したセッションだけを操作する。履歴と設定は CLI と共有し、`claude --resume` で端末と行き来する |
| Zed（ACP） | Agent SDK を 1 つの変換層に閉じ込め、画面は別の約束（ACP）だけを見る |
| durun-dashboard（避ける例） | 状態ごとに 6 通りの届け方を使い分けた結果、状態ごとに別のバグが出た |

### 新しく設計するもの

- 種類ごとの「できること」を、会話の値（`can`）として配る。アプリは種類を見て分岐せず、`can.send` が偽なら送信欄を出さない。断る理由も値で渡す。
- 引き取りと「端末で続ける」を、止まり終えたことを確かめる手順を挟んだ 1 つの操作にする（不変条件 5）。

### 実装で決めたこと（単位 F）

| 点 | 決めたこと |
|---|---|
| 一覧に出す見るだけの会話 | SDK の `listSessions({ limit: 50 })`（`dir` なし）と、生きているセッション記録を合わせる。入口が `cli`（端末の対話と `--bg`）のものだけを出し、`-p`（`sdk-cli`）と Agent SDK（`sdk-ts`）は出さない。入口は会話ログの頭 16KB から読み、読めたら覚える。表に載っている session id は外す |
| 見るだけの会話の id | Claude Code の session id をそのまま使う。引き取った後も同じ id で表に載せるので、画面の選択が外れない |
| 状態 | 生きているセッション記録の `status` から出す（`busy` は working、`idle` は idle、ほかは unknown）。記録が無ければ stopped。生死は一覧ではシグナル 0、引き取りでは開始時刻つきで OS に問う（Windows は記録の `procStart` が OS の開始時刻） |
| 一覧の読み直し | セッション記録のディレクトリを `fs.watch` で見張り、静まって 300 ミリ秒後に読み直す。一覧の GET でも読み直す。開いている見るだけの会話の履歴は、そのとき会話ログの末尾を読み足す（ターンの途中の書き足しは、記録が変わるまで出ない） |
| 止まり終え待ち | 時刻で問い合わせを繰り返さず、OS に終わりを待たせる（Windows は `Wait-Process`、Mac は `caffeinate -w`）。上限は 5 秒で、最後にもう一度生死を問う。端末で `/exit` した直後の引き取りも通る |
| 引き取りの生死の判定 | 疑わしいときは動いているとみなす。居ないと決めるのはシグナル 0 の ESRCH か開始時刻の違い（PID の再利用）だけで、開始時刻の問い合わせの失敗は動いているとする。記録に加えて、その id を `--resume` の引数に持つ claude のプロセス（Windows は `Win32_Process`、Mac は `ps`）も探す。書き途中で読めない記録は 200 ミリ秒後に 1 度読み直し、それでも読めなければ断る。一覧の「端末で動いている」と引き取りは同じ判定（platform の `createLivenessJudge`）を使う。止まったのを見たら 1.5 秒置いて探し直し、同じ会話を開き直したプロセスがあれば待つ（4 回まで）。判定の材料は `GET <id>/liveness` で読める |
| 端末へ渡した直後 | 端末の claude の記録かプロセスを見るまでは starting と出し、引き取りを断る（窓が開くまでや信頼の確認の間は記録が無い）。1 時間見えなければ、端末は開かなかったとみなす |
| 引き取りの起動 | 止まり終えを確かめたら、すぐ `resume` で起動して持つ（最初の送信を待たない）。待つ間に人間が端末で再開して、書き手が 2 つになるのを防ぐ |
| 端末で続けるの断る条件 | ターンの途中（starting、working、waiting）と、送っていない発言か、流してまだ届いていない発言があるとき。`to: 'terminal'` は durun-os の端末で続ける（単位 K） |
| 端末で続けた会話 | 表の区切りに `ended_by = 'release'` を書き、見るだけとして出す。引き取り直すと消す。端末を開けなければ書き戻して、持つ会話のまま理由を返す |
| OS の端末 | Windows は `cmd /c start` を通して Windows Terminal（`wt -d <cwd> claude --resume <id>`）、無ければ claude を直に開く。Mac は `osascript` で Terminal.app を開いて `activate` する。親のセッションの環境変数は渡さない。Linux は断る |
| 端末の窓を前に出す | Windows は前面のプロセスから起動したときだけ窓が前に出る。画面のボタンからは、サーバーが起動の中身（`launcher: 'caller'` で返す `OsTerminalLaunch`）を組み立て、前面にいるホストのメインが `start` で起動する（VS Code の「外部ターミナルで開く」もメインのプロセスから `cmd /c start` で起動する）。起動に失敗したら `release-abort` で持つ会話に戻す。呼び手が起動しないとき（session-check）はサーバーが起動し、窓はタスクバーで点滅する |

## 起動に頼らない読み

不変条件として、**読むだけの操作は `claude` のプロセスを 1 つも起動しない**。起動が要るのは送信と操作のときだけにする。

| 読むもの | 読む元（どれも起動しない） |
|---|---|
| 一覧、状態 | 会話の表、SDK の `listSessions()` と `getSessionInfo()`（頭と尾だけを読む。313MB の会話ログで 2 ミリ秒）、セッション記録、握っているストリーム |
| 履歴、検索、枝分かれ | 索引と会話ログ |
| スラッシュコマンドの一覧 | 起動のついでに `supportedCommands()` で聞き、会話と作業フォルダごとに覚えたもの（表 `slash_commands`） |
| アカウントの身元、使用量 | 前に起動したときの `init` と上限の知らせを、アカウントの表に覚えたもの。見た時刻を添える |
| フックの健全性 | サーバーが数えた値 |

- 覚えた値が無いものは「分からない」と出す。分かるようにするためだけの起動はしない。
- 会話を開いても起動しない。止まっている持つセッションは `stopped` のまま履歴を出し、最初の送信か操作で `resume` する。送信は列に入れた時点で `queued` を返し、画面は起動を待たずに履歴を出し続ける。
- fork は SDK の `forkSession()` で会話ログだけを作り、新しい会話は `stopped` で一覧に出す。プロセスは最初の送信で起動する。
- 起動を伴う API は `SessionsControl` の側にだけ置き、`SessionsHost`（読む側）の実装からは `driver` を呼べない形にする。サーバーの中で、読む経路が `claude-link` の `transcript` と `platform` だけを import することをテストで確かめる。

Agent SDK の関数は次のように分け、起動するものは読む経路で使わない。

| 分け | 関数 | 使う場所 |
|---|---|---|
| 起動しない（実物で確かめた） | `listSessions()`、`getSessionInfo`、`getSessionMessages`、`forkSession(id, …)` | 一覧の題名と抜粋、会話ログの形が読めないときの代わりの読み、fork |
| git を起動しうる | `listSessions({ dir })`（`git worktree list` を起動する）。`dir` を付けた `getSessionInfo` と `getSessionMessages`（指定の場所に無いときだけ） | `dir` を付けずに呼ぶ。付けるなら `includeWorktrees: false` |
| 動いている `query()` が要る | `supportedCommands`、`accountInfo`、`initializationResult`、`getContextUsage`、`setModel`、`interrupt`、`rewindFiles` | 持つセッションが動いている間だけ呼び、結果を覚える |
| 起動する | `query()`、先に起動しておく `startup()` | 送信と操作だけ |

SDK の読む関数は呼んだプロセスの `CLAUDE_CONFIG_DIR` で会話ログの場所を決めるので、サーバー自身の環境変数を合わせる。`query()` が起動するのは SDK に同梱の `claude.exe` で、PATH の `claude` とは別の実行ファイルになる。どちらを使うかは「決めてもらうこと」に挙げる。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| opcode、VS Code 拡張の履歴の一覧 | 会話ログのファイルから一覧と履歴を出し、開いただけでは起動しない |
| durun-dashboard（避ける例） | bg の一覧と状態を読むたびに `claude agents --json` を起動し、使用量を読むたびに `claude -p` を起動して `get_usage` を送り、題名と要約を作るために `claude -p` を起動していた |

### 新しく設計するもの

- 起動したときに分かることを、起動のついでに全部覚える。身元、スラッシュコマンド、モデル、MCP の状態、使用量を `init` と知らせから取り、次に読むときは覚えた値を返す。覚えた値に、見た時刻と「どの起動で見たか」を添える。古い値であることを画面が出せる。

## 層の置き場所

```mermaid
flowchart TB
  A[apps: session-chat など] -- ctx.host.sessions --> S[sdk: 契約の型]
  SY[system と hosts: 口の実装] -- HTTP と SSE --> SV[server: 会話の表・送信の列・索引の持ち主]
  SV --> L[claude-link: Claude Code との中継]
  L --> Q[Agent SDK の query]
  L --> J[会話ログの読み手]
  L --> P[OS の互換レイヤー]
  Q --> CC[Claude Code]
```

| 置くもの | 場所 | 理由 |
|---|---|---|
| 契約（会話、履歴の項目、送信、操作、フック、アカウント、端末の型と `SessionsHost`） | `sdk/src/sessions.ts`（`index.ts` から出す） | アプリが見てよいものは sdk 1 枚に絞る |
| 口の実装（HTTP を呼び、差分を当てる） | `system`（画面側の写し）と `hosts/electron`（トークンを持って HTTP を話す） | 今の `resources` と同じ経路に載せる |
| 権威（会話の表、送信の列、索引、フックの照合） | `server` | 送信の順番を決めるのはサーバー（design.md「どのプロセスで動くか」） |
| 端末のプロセスと、会話ごとの書き手の表 | `server`（node-pty）。葉は `apps/terminal` | 画面を閉じても端末を生かし、書き手の受け渡しを 1 か所で決める |
| Claude Code に触る実装（Agent SDK、会話ログの形式、セッション記録、OS の差） | 新しいパッケージ `claude-link/` | 外部の依存と非公開の形式を 1 か所に閉じ込め、サーバー抜きでテストする |

人間の方針の「sdk に集約」はアプリから見える口を sdk 1 枚にすることとして受け取った。sdk は画面で動くので、子プロセスを起動する実装は置けない。実装は `claude-link` に集め、サーバーが載せる。

依存の向きを 3 か所変える（「決めたこと」）。3 つ目は `server` の外のモジュールに端末のための `node-pty` を足すこと。

1. `server` が `claude-link` に依存する。今の表では `server` はほかのパッケージに依存しない。
2. `claude-link` が外のモジュール `@anthropic-ai/claude-agent-sdk` に依存する。今の表では、サーバー側の外のモジュールは Node の組み込みだけ。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| VS Code の `vscode.d.ts` | 契約を 1 枚に置く |
| Zed の `claude-agent-acp` | Agent SDK との変換を、本体と別のパッケージにする |

### 新しく設計するもの

- `claude-link` の中を 3 つの口に分ける。`driver`（持つセッションの起動と入出力）、`transcript`（会話ログと索引）、`platform`（OS の差）。サーバーはこの 3 つの口だけを呼ぶ。`driver` の入出力の約束はプロセスの持ち主を後から差し替えられる形にする（サーバーの中で持つ形から、別プロセスの番人へ。「決めたこと」）。

## sdk の API の形

capability は 2 つに分ける。`sessions` は読むだけ、`sessions.control` は書く操作を足す。骨格だけを示す（`Question`、`Part`、`Attachment`、`PendingAnswer` の中身は実装で決める）。

```ts
/** durun-os が振る会話の id。Claude Code の session id が変わっても変わらない。 */
export type ConversationId = string;
export type ItemId = string;
/** 購読を外す関数。 */
export type Unwatch = () => void;
export type ConversationState = 'starting' | 'idle' | 'working' | 'waiting' | 'stopped' | 'failed' | 'unknown';
type PlaceOp = 'archive' | 'trash' | 'restore' | 'discard';
type Op = 'send' | 'command' | 'answer' | 'interrupt' | 'compact' | 'clear' | 'fork' | 'rewind' | 'resume' | 'adopt' | 'release' | 'switchAccount' | 'setModel' | 'handover' | PlaceOp;
/** その会話に今できること。できないときは理由を持つ。 */
export type Can = Record<Op, true | { no: string }>;
export type Conversation = {
  id: ConversationId; ownership: 'owned' | 'observed'; state: ConversationState;
  /** 今の Claude Code の session id。同定には使わず、表示と「端末で続ける」に使う。 */
  claudeSessionId: string; cwd: string; title: string;
  /** 分かれた元。fork と、別の会話として切り出した rewind で付く。 */
  origin?: { conversation: ConversationId; at: ItemId; kind: 'fork' | 'rewind' };
  /** 利用者とアプリが付けた情報。キーは「アプリの id.名前」。 */
  labels: Record<string, string>;
  /** 人間の答えを待っているもの。照合のキーは toolUseId の 1 つだけ。 */
  pending: Pending[];
  can: Can; hooks: HookHealth; updatedAt: number;
  /** 覚えている身元と違う、届いた身元。付いている間は送信を待たせる。 */
  unverifiedIdentity?: SeenIdentity;
  /** 届かなかったことを人間がまだ片付けていない送信。古い順。 */
  undelivered?: { clientId: string; reason: string }[];
  /** picked は指定したモデル、used は最後のターンが使ったモデル。 */
  model?: { picked?: string; used?: string };
  /** アーカイブかゴミ箱にあるときだけ付く。 */
  place?: 'archive' | 'trash';
};
export type Pending =
  | { id: string; kind: 'permission'; tool: string; input: unknown }
  | { id: string; kind: 'question'; questions: Question[] };
export type Sender = { kind: 'human' | 'app' | 'agent' | 'workflow'; id?: string };
export type Item = {
  id: ItemId;
  /** 表示している枝の中の通し番号。ページ送りの位置に使う。 */
  seq: number;
  kind: 'user' | 'assistant' | 'tool' | 'compact' | 'clear' | 'notice' | 'unknown';
  at: number; sender?: Sender; parts: Part[]; subagent?: string;
  /** 書き途中。確定すると同じ id で draft の無い項目が届く。 */
  draft?: boolean;
  /** この項目から分かれた別の枝の数。 */
  branches?: number;
};
export type HistoryPage = { items: Item[]; hasMore: boolean; rev: number };
export type HistoryPatch = { append?: Item[]; update?: Item[]; remove?: ItemId[] };
/** まだ流していない送信の中身と、人間ができること。できないときは理由を持つ。 */
export type UnsentDelivery = { text: string; sender: Sender; files?: { name: string; mediaType: string }[]; can: Record<'edit' | 'cancel', true | { no: string }> };
/** unsent は queued と held の間だけ付く。cancelled は、流す前に人間が取り消したもの。 */
export type Delivery = { clientId: string; state: 'queued' | 'held' | 'writing' | 'accepted' | 'recorded' | 'failed' | 'cancelled'; reason?: string; item?: ItemId; unsent?: UnsentDelivery; failed?: FailedDelivery };
/** failed は、届かず、まだ片付けていない間だけ付く。files は添えていたものの名前。 */
export type FailedDelivery = { text: string; sender: Sender; files?: string[] };
export type HookEvent = { conversation: ConversationId; name: string; at: number; payload: unknown; from: 'callback' | 'stream' | 'http' };
/** byEvent はフックの種類ごとの、来るはずだった数と来た数。 */
type HookCount = { expected: number; received: number; failed: number; lastAt?: number; lastError?: string };
export type HookHealth = { state: 'ok' | 'degraded' | 'silent' | 'off'; byEvent: Record<string, HookCount> };

export type SessionsHost = {
  list: () => Promise<Conversation[]>;
  watch: (w: ResourceWatcher<Conversation[], { upsert: Conversation[]; remove: ConversationId[] }>) => Unwatch;
  history: {
    /** before を省くと末尾の 1 ページ。leaf を渡すと別の枝を読む。 */
    page: (id: ConversationId, opts?: { before?: number; limit?: number; leaf?: ItemId }) => Promise<HistoryPage>;
    watch: (id: ConversationId, w: ResourceWatcher<HistoryPage, HistoryPatch>) => Unwatch;
    branches: (id: ConversationId, at: ItemId) => Promise<{ leaf: ItemId; preview: string; at: number }[]>;
  };
  /** 起きたフックを受ける。受けるだけで、Claude Code の動きは変えない。 */
  hooks: { on: (name: string, fn: (e: HookEvent) => void) => void };
  label: (id: ConversationId, key: string, value: string | undefined) => Promise<void>;
};

export type SessionsControl = {
  start: (opts: { cwd: string; prompt?: string; model?: string; permissionMode?: string }) => Promise<Conversation>;
  /** ユーザーの発言として送る。clientId は送り手が振り、同じ clientId の再送は 1 回として扱う。 */
  send: (id: ConversationId, msg: { clientId: string; text: string; attachments?: Attachment[] }) => Promise<Delivery>;
  onDelivery: (id: ConversationId, fn: (d: Delivery) => void) => Unwatch;
  /** まだ流していない送信の本文を直す・取り消す。もう流していれば、理由を message に入れて reject する。 */
  editDelivery: (id: ConversationId, clientId: string, text: string) => Promise<Delivery>;
  cancelDelivery: (id: ConversationId, clientId: string) => Promise<Delivery>;
  /** その会話で使えるスラッシュコマンドの一覧と、その実行。一覧は覚えた値を返し、起動しない。 */
  commands: (id: ConversationId) => Promise<{ name: string; description: string; argumentHint?: string }[]>;
  command: (id: ConversationId, name: string, args?: string) => Promise<Delivery>;
  answer: (id: ConversationId, pendingId: string, answer: PendingAnswer) => Promise<void>;
  interrupt: (id: ConversationId) => Promise<void>;
  compact: (id: ConversationId, instructions?: string) => Promise<void>; clear: (id: ConversationId) => Promise<void>;
  fork: (id: ConversationId, opts?: { at?: ItemId }) => Promise<Conversation>;
  /** files が真なら、その時点のファイルにも戻す。as が fork なら元の会話を残して別の会話にする。 */
  rewind: (id: ConversationId, opts: { to: ItemId; files: boolean; as: 'inPlace' | 'fork' }) => Promise<Conversation>;
  resume: (id: ConversationId) => Promise<void>; stop: (id: ConversationId) => Promise<void>;
  /** 見るだけのセッションを引き取る。release は逆向きで、durun-os の端末か OS の端末で続ける。 */
  /** 会話の置き場所を移す。「会話の置き場所」の節。 */
  archive: (id: ConversationId) => Promise<void>; trash: (id: ConversationId) => Promise<void>;
  restore: (id: ConversationId) => Promise<void>; discard: (id: ConversationId, opts: { confirm: true }) => Promise<void>;
  adopt: (id: ConversationId) => Promise<Conversation>;
  release: (id: ConversationId, opts: { to: 'terminal' | 'external' }) => Promise<void>;
  setModel: (id: ConversationId, model: string) => Promise<void>; setPermissionMode: (id: ConversationId, mode: string) => Promise<void>;
};
```

操作と、中で使う公開の手段の対応。

| 操作 | 手段 | id |
|---|---|---|
| 発言 | ストリーミング入力に、`uuid` を付けた `SDKUserMessage` を流す | 変わらない |
| スラッシュコマンド、compact | 発言の先頭に `/名前` を書いて流す。compact は `compact_boundary` が返るのを待つ | 変わらない |
| clear | `/clear` を流す。`conversation_reset` の後に新しい id の `init` が届き、会話ログは別のファイルになる | 変わる |
| 権限と質問の答え | `canUseTool` の戻り値 | 変わらない |
| 割り込み | `interrupt()` | 変わらない |
| fork | `forkSession(id, { upToMessageId })`。会話ログだけを作り、起動しない（12 ミリ秒）。uuid は振り直され、ファイルの undo の履歴は写らない | 新しい id |
| rewind | 会話は `resumeSessionAt`（`as: 'fork'` は `forkSession` を合わせる）。ファイルは `rewindFiles()` で、チェックポイントを有効にして起動する | `inPlace` は変わらない |
| resume、引き取り | `resume` | 変わらない |

会話の rewind を直接呼ぶ API は無いが、`resumeSessionAt` で足りる。実物では、同じ id のまま同じ会話ログに続きが書かれ、戻った先の項目が子を 2 つ持つ枝になった（端末の rewind が作る枝と同じ形）。fork した会話では undo の履歴が無いので、fork より前の時点へのファイルの rewind は `can.rewind` の理由を付けて断る。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| Agent SDK | 操作の語彙（`interrupt`、`setModel`、`forkSession`、`supportedCommands`）をそのまま使う。独自の呼び名を作らない |
| design.md の `ResourcesApi` | 一覧と履歴の購読を、全量 1 回と差分の `ResourceWatcher` の形に揃える。資源の購読の口は、どれも解除の関数（`Unwatch`）を返す。外さなければ、葉を閉じるときにシステムが外す |
| Language Server Protocol | できることを値で配る |

### 新しく設計するもの

- `Can` に断る理由を持たせる。「質問に答えるまで送れない」「端末で動いているので送れない」を、アプリが文言を作らずに出せる。
- 発言の口（`send`）と答えの口（`answer`）を分ける。答えを待っている会話への `send` は `held` で止め、答えとして使わない（不変条件 3）。
- 送り手の印（`Sender`）を項目に残す。人間の発言とアプリやワークフローの発言を、履歴で見分けられる。

## 同一性

durun-os の「会話」を、Claude Code の session id とは別に持つ。会話は id の列を持ち、利用者の付けた情報は会話に付ける。

| 操作 | 会話 | 利用者の付けた情報 |
|---|---|---|
| compact | 同じ会話。id は変わらない | そのまま |
| clear | 同じ会話。新しい id を列に足し、履歴には区切りの項目を入れる | そのまま |
| resume、引き取り、端末で続ける | 同じ会話 | そのまま |
| rewind（その場） | 同じ会話。枝が増える | そのまま |
| fork、rewind（切り出し） | 新しい会話。`origin` に元と分かれた項目を持つ。fork 先の項目は uuid が元と違うので、分かれ目は元の側の id と fork 先の末尾の id の両方で覚える | 写す。名前には分かれたことを足す |
| 見るだけのセッションの複製（`--bg` の再開など） | 新しい会話。元を推せれば `origin` を付ける | 推せたときだけ写す |

id を後から追わないために、次の 3 つを組み合わせる。

1. 起動の前に id を決める。`query()` の `sessionId` に durun-os が作った UUID を渡し、会話の表に書いてから起動する。`sessionId` は `resume` と一緒には渡せないので、再開では表にある id を使う。fork は `forkSession()` の戻り値の id を表に書く。
2. 子プロセスに会話の id を持たせる。環境変数 `DURUN_OS_CONVERSATION` と、durun-os の MCP サーバーの URL に会話の id を入れる。MCP の呼び手が URL で決まるので、PID から引く仕組みが要らない。
3. id の変化を 2 つの口で受ける。ストリームの `system` の `init` と、フックの `SessionStart`（`source` が `clear`・`compact`・`fork`・`resume`）。食い違ったらストリームを採る。

MCP の URL の会話の id が本人のものかは、起動のたびに渡すトークンで確かめる（design.md の「呼び手の決め方」）。

見るだけのセッションは Claude Code の id ごとに会話を 1 つ作る。`/clear` で id が変わると、任意のプラグイン（「フック」の節）を入れていない限り、同じ会話だと決める材料が無い。そのときは別の会話として並べ、人間が手でつなげる操作（会話の統合）を用意する。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| git の ref とコミット | 変わらない名前（会話）が、変わる実体（session id）を指す |
| durun-dashboard の「複製へ情報を写す」 | fork した先へ利用者の情報を写す。ただし後追いではなく、起動の前に決める |

### 新しく設計するもの

- 会話の表（`conversations`）と id の列（`segments`）。`segments` は `{conversation, claudeSessionId, transcriptPath, startedBy, startedAt, endedBy}` を持つ。
- 会話ログの場所は `segments` に持ち、会話ログが実際にある場所でだけ書き換える（不変条件 7）。worktree に入って場所が変わったら探し直す。
- PID は `initializationResult()` の `pid` で受け、開始時刻と組にして覚え、再利用された PID を別のプロセスとして扱う（不変条件 8）。

### 実装で決めたこと（単位 D）

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| rewind の `to` | 戻る先の発言。その発言の直前の行までを残し、ファイルはその発言を送った時点に戻す。発言のほかの項目と、最初の発言は断る | Claude Code の `/rewind`、`rewindFiles(userMessageId)` |
| その場の rewind | プロセスを止め、戻った先の行を表（`rewinds`）に書き、次の起動で `resumeSessionAt` に渡す。続きが書かれる（`result`）までは、その行を葉として履歴を読む | 端末の rewind（戻った先から次の発言で枝が分かれる。「確かめたこと」の `resumeSessionAt`） |
| ファイルのチェックポイント | 持つセッションでは常に `enableFileCheckpointing` を付ける。後から有効にしても前の変更には戻れないため | |
| fork より前へのファイルの rewind | 戻る先の発言が fork 先の最後の行（`origins.leaf`）の祖先なら断る。断る理由は「最初の発言」より先に返す | |
| clear の後の履歴 | id の列の会話ログを古い順につなぎ、間に `clear:<新しい id>` の区切りを挟む。`seq` は列全体の通し番号。fork と rewind は今の id の会話ログの中だけを対象にする | |
| compact と clear の戻り | 送信の列に `/compact`・`/clear` を載せた時点で返す。終わりは一覧の状態と履歴の区切りで分かる（圧縮は数十秒かかり、HTTP を待たせない） | |
| fork の題名と情報 | 題名の末尾に「（分岐）」を足し（重ねない）、`forkSession` の `title` にも渡す。`labels` と model・permissionMode を写す | durun-dashboard の「複製へ情報を写す」 |
| 断る理由 | `can` と同じ文を 409 の `error` で返す。アプリはどちらもそのまま出せる | |
| ホストの口 | compact・clear・fork・rewind・resume・stop・command・label・edit-delivery・cancel-delivery は 1 つの口（`conversations:op`、`CONVERSATION_OPS`）で中継する。先に入った adopt・release・account は専用の口のまま残す | |
| 履歴の読み直し | `history.reload` を 1 つにし、手元の 1 ページを会話ログから読み直して remove・append・update で流す。枝の替わり（その場の rewind）と、見るだけの会話の端末の書き足しの両方に使う | |
| 止めて起こし直すときの書き手 | rewind・resume で止めたプロセス（`stopProcess`）は exit を捨てるので、止めた時点で書き手の表の `sdk` を外す。止まり終えを待つ手続き（端末で続ける・アカウントの切り替え）は `stopOwned` で exit を待つ | |

## 会話の置き場所

会話は一覧・アーカイブ・ゴミ箱のどれか 1 つにある。権威はサーバー（表 `places`、可否と操作は `server/src/conversationPlaces.ts`）で、`claude` を起動せず、Claude Code の会話ログと作業フォルダには書かない。意味は Gmail のアーカイブと Windows のごみ箱に倣う（どちらも記憶に基づく）。

| 操作 | 意味 |
|---|---|
| `archive` | 一覧から外すだけ。見るだけの会話にもできる |
| `trash` | 破棄を待つ場所に置く。自動では消さない。durun-os の表にある会話だけ |
| `restore` | 入れる前の場所に戻す |
| `discard` | ゴミ箱の会話を durun-os の表から消す。戻せない |

| 点 | 決めたこと |
|---|---|
| 移せない会話 | 作業中、確認待ち、引き継ぎの途中、端末で動いている、届いていない発言がある。`Can` の理由か例外で断る |
| 動いている待機中の会話 | プロセスを止めてから置く。止まり終えなければ置かない |
| 置いている会話への操作 | 読むことと移すことだけができる。送信と `context tell` は、自動で戻さず断る。画面は送信欄の代わりに「元に戻す」を出す |
| コンテキストの担当 | 置いている会話の担当は残すが、ほかの会話が取れる。アプリ「コンテキスト」は置いている会話を出さない |
| 破棄で消すもの | 会話の行、送信の列、コンテキストの会話の列など。タスクと外の参照の担当は空にする。タスク、資料、メモ、会話ログ、作業フォルダは残す |
| 残った会話ログ | 破棄した session id を覚え、見るだけの会話として一覧に戻さない。端末で続きが書かれたら一覧に出す（アーカイブした見るだけの会話も同じ） |
| 破棄の確認 | 画面で人間に確かめる。HTTP は `confirm: true` が無ければ断り、MCP の命令は無い |
| 題名の変更 | ラベル `session-chat.title` に置く。空にすると Claude Code の題名に戻る |

## 送信欄

型は `sdk/src/sessions.ts`、画面は `apps/session-chat` の `composer.tsx`。補完のキー（上下、Enter か Tab、Esc）と、下書きを会話ごとに持つことは durun-dashboard に倣う。

| 点 | 決めたこと |
|---|---|
| コマンドの補完 | `/` で始めると、`commands()` が返すコマンドとスキルを候補に出す。まだ覚えていなければ空で、そのために起動しない |
| モデルの切り替え | `setModel`。動いていれば次の応答から、止まっていれば次の起動から使う。空文字で既定に戻す |
| モデルと権限の指定 | 会話の表の `model`・`permission_mode` に持ち、サーバーを起こし直した後の起動、引き継ぎ、`context start` の権限の判定にも使う。OS と durun-os の端末で続ける claude には渡さない |
| 下書き | 会話の id ごとに葉の保存値に持つ。引き継いだら次の会話へ移す |
| 添付できるもの | 画像（PNG・JPEG・GIF・WebP、7.5MB まで）、PDF、UTF-8 の文字だけのファイル（256KB まで）。合計 20MB まで。貼り付けた画像も添えられる |
| 添付の置き場所 | 中身は送信の列の表に置き、待ちと起こし直しをまたいで届ける。会話ログに載るか、取り消すか、失敗したら消す。起動のときには、これから流す送信に属さない添付を消す。下書きの添付は名前だけを保存し、開き直すと添付し直しを求める |
| 送るキー | Ctrl+Enter。日本語入力の変換中は送らず、候補も確定しない |
| 送信中の欄 | 先に空け、断られたら本文と添付を戻す |

effort の切り替えと `@` のファイル補完は、口も決まりも無い。

## 履歴の速さ

読む元を 2 つに分ける。

| 場面 | 読む元 | 速さ |
|---|---|---|
| 持つセッションの進行中 | ストリームのメッセージ（公開） | 届いた順に出す |
| 開いた直後 | 索引があれば索引。無ければ会話ログの末尾 2MB を読み、葉から親をたどる | 314MB のログで 0.06 秒（`session-sdk-surfaces.md` の実測） |
| 古い分のページ送り | 索引の位置から、要る行だけを読む | 行数に比例しない |
| 索引を作る | ワーカースレッドで頭から読む。読んだ位置から続ける | 314MB で 1〜1.7 秒。1 回だけ |
| 会話ログの形が読めないとき | SDK の `getSessionMessages` | 313MB で約 0.5 秒。`limit` を付けても全体を読むので、ページ送りのたびには呼ばず、1 回読んだ結果を持つ |

索引は会話ログのファイルごとに持つ。

| 持つもの | 使い道 |
|---|---|
| ファイルの大きさ、更新時刻、読み終えたバイト位置 | 続きだけを読む（不変条件 10） |
| 行ごとの `uuid`、親、種類、時刻、バイト位置と長さ | ページ送りで要る行だけを読む |
| 今の葉、子を 2 つ以上持つ親、compact の境界とその前の枝へのつながり（`logicalParentUuid`） | 枝分かれと、compact をまたぐページ送り |
| 行数、索引の作り方の番号 | 番号が違えば作り直す。題名と抜粋は索引に持たず、`getSessionInfo()`（`summary`、`customTitle`、`firstPrompt`、`lastModified`）から出す |

- 保存先は durun-os のデータディレクトリ。Node の組み込みの `node:sqlite` に置く（外の依存を増やさず、途中で止まっても壊れにくい。確かめた環境は Node 24）。作り直せるものなので、壊れたら捨てる。保存は読み進めるたびにする。終了のシグナルを当てにしない（Windows の `node --watch` はシグナル無しで止める）。
- 追記の検知はファイルの監視と、動いている会話だけの定期の確かめ直しを併用する（不変条件 11）。一覧は更新時刻と大きさが前回と同じファイルを読まない。
- 枝分かれは今の葉から親をたどった 1 本を既定で返す。分かれ目の項目に `branches` を付け、別の枝は `history.branches` と `page({ leaf })` で読む。
- compact は境界を項目 1 つ（要約つき）として出す。境界より前も同じ会話の履歴としてページ送りで読める。要約の行は `type` が `user` で `isCompactSummary` が付くので、ユーザーの発言に数えない。サブエージェントは親の項目に要約だけを載せ、中身は別のページとして読む。

差分の配信は design.md の `rev` の仕組みにそのまま載せる。

| 決めること | 内容 |
|---|---|
| 資源の名前 | 一覧は `conversations`、履歴は `conversation/<id>` |
| 全量 | 履歴の全量は末尾の 1 ページ（`HistoryPage`）。古い分は `page({ before })` で HTTP から読む |
| 差分 | `HistoryPatch`。追記は `append`、書き途中から確定への置き換えは `update`、枝の切り替えと rewind は `reset` で全量を取り直させる |
| 書き途中 | 文字が届くたびに版を進めず、まとめて（目安 50 ミリ秒）`update` を 1 つ流す。直近 64 件の履歴があふれても、飛んだら全量という決まりで回復する |
| 履歴の資源の登録 | 開いている会話だけ登録する。閉じたら外す |

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| durun-dashboard の `log-summaries.json` | 要約を作り方の版つきで残し、続きから読む。メインスレッドで巨大なファイルを読まない |
| git の packfile の索引 | 本体を読まずに、位置の表から要るところだけを読む |

### 新しく設計するもの

- 進行中はストリーム、過去は会話ログという 2 つの元を、同じ `Item` に揃える変換を `transcript` に置く。両方に同じ `uuid` が出るので、会話ログに載った時点でストリーム由来の項目を確定に替える。索引が無い間も末尾から先に出し、索引づくりは裏で進める。

## 送信の確かさ

送信はサーバーの「送信の列」に入れてから流す。列は会話ごとの FIFO で、人間の発言を先にする（design.md「セッションの交通整理」）。

```mermaid
stateDiagram-v2
  [*] --> queued: 列に入れて保存
  queued --> held: 答え待ちがある
  held --> queued: 答えが済んだ
  queued --> cancelled: 人間が取り消す
  held --> cancelled: 人間が取り消す
  queued --> writing: 子プロセスへ書き始める
  writing --> accepted: 同じ uuid の発言がストリームに返る
  accepted --> recorded: 会話ログに同じ uuid の行がある
  writing --> queued: 再起動後、会話ログに無い
  writing --> recorded: 再起動後、会話ログにある
  queued --> failed: 起動できない・期限切れ
  writing --> failed: 止めた時点で流している途中で、会話ログに無い
  recorded --> [*]
```

- **届いたと決める条件**は 2 つだけ。流した発言に自分で付けた `uuid` が、ストリームに返ってきたとき（`accepted`）と、会話ログに同じ `uuid` の行があるとき（`recorded`）。プロセスの終了コードや、書き込みの成功では決めない（不変条件 2）。ストリームに返させるには `--replay-user-messages` が要り、SDK は既定で付けないので `extraArgs` で足す。実物では、返ってきた発言と会話ログの行が、付けた `uuid` と同じ値になった。
- **途中の状態**は変わるたびに保存する。保存するのは `clientId`、`uuid`、会話、本文、送り手、状態、理由。
- **再起動の突き合わせ**は起動のたびに `writing` のものを会話ログと照らす。あれば `recorded`、無ければ `queued` に戻して、`resume` の後に同じ `uuid` で流し直す。
- 止まっている持つセッションへの送信は `resume` してから流す。起動に失敗したら理由を残して `failed` にし、本文は消さない。
- 作業中の会話への送信はそのままストリーミング入力に流す（Claude Code がターンの合間に読む）。止めて再開する道は持たない（不変条件 4）。子プロセスの起動はワーカーか非同期で行い、HTTP の応答は列に入れた時点で返す（不変条件 9）。

### 届かなかった送信

`failed` になった送信は、本文を表に残し、人間が片付けるまで会話の `undelivered` に数える。起こし直しても残る。

| 点 | 決めたこと |
|---|---|
| 配り方 | 送信の資源に `failed`（本文、送り手、添付の名前）を付けて配る。直近 50 件の外になっても、片付くまで配る。添付の中身は捨てる |
| 片付ける | `cancel-delivery` を `failed` の送信に呼ぶ。行は残し、同じ `clientId` の送り直しで届かないようにする |
| 会話の葉 | 「届かなかった送信」の欄に理由と本文を出す。「送り直す」（人間の本文だけ。送ってから元を消す）、添付があったものは「送信欄に入れる」、「消す」（`apps/session-chat/src/failed.tsx`） |
| エージェントの送信 | 流した後で失敗したら、送った会話へ発言として返し、返せたら片付ける。返せないか、返す発言も失敗したら、人間に残す（`server/src/undelivered.ts`） |
| エージェントの送信がその場で失敗 | `tell`・`start` の呼び手へのエラーで伝え、数えない |

知らせと要対応の出し方は design.md の「会話の知らせと印」。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| メールの送信トレイ、Transactional Outbox | 先に保存してから送り、送れたことを相手の記録で確かめる |
| durun-dashboard の `sending` の保存 | 起動時に届け直す。会話ログに本文があれば送らない |
| Stripe の Idempotency-Key | 同じ `clientId` を 1 回として扱う |

### 新しく設計するもの

- 照合を本文ではなく `uuid` でする。同じ文を 2 回送っても取り違えない。

### 流す前の送信を直す・取り消す

まだ流していない送信（`queued` と `held`）は、ホストの口の `edit-delivery`（`clientId`、`text`）と `cancel-delivery`（`clientId`）で変える。流した後は Claude Code の側にあり取り戻せないので断る。

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| 直せる範囲 | 直せるのは人間の送信だけ。取り消しは送り手を問わない。引き継ぎの最初の発言は、直すのも取り消すのも断る | — |
| 直した送信 | 待つ順番と `uuid` は変えず、履歴の項目の本文も替える | — |
| 取り消した送信 | 状態 `cancelled` で行を残し、同じ `clientId` の送り直しでも届けない。履歴の項目は消す | — |
| 画面 | 会話の葉の送信欄の上に、`held` の送信を並べる | durun-dashboard の保留の一覧 |
- 届け方を 1 通りにする。状態で経路を変えず、止まっていれば起こす、答え待ちなら待たせる、の 2 つだけを列が決める。

### 手続きの途中、ターンの始まり、止めた送信

| 点 | 決めたこと |
|---|---|
| 手続きの途中の送信（断る） | 引き取り、端末で続ける、発言の時点へ戻す操作、一覧から外す操作の途中は、`send` を理由つきで断る。手放した後の列に残すと、引き取るまで届かないため |
| 手続きの途中の送信（待たせる） | アカウントの切り替え、引き継ぎ、プロセスが止まり終える前は、列で `held` にする。引き継ぎの分は次の会話の列へ移す。閉じかけのプロセスへ流して失わないため |
| 手続きの重なり | 上の手続きとアカウントの切り替えは 1 つの会話に 1 つずつ走らせ、途中の `resume` と 2 つ目の手続きは断る |
| 外の端末を開く直前 | ほかの書き手が居ないことを確かめてから開く |
| ターンの始まり | ストリームの `init` で知り、待機中に届いたら「作業中」にする（作業中に送った発言や、裏の作業の知らせで始まるターン）。`/clear` の後の新しい id の `init` は、流している送信があるときだけ |
| 止めた送信 | 止めた時点で流している途中だった送信は、プロセスが止まり終えてから会話ログと照らし、載っていなければ「止めました」で `failed` にする。引き継ぎやサーバーの起こし直しで後から流れない |
| 流している途中の送信がある間 | アーカイブ、ゴミ箱、引き継ぎ、端末で続ける、アカウントの切り替えを断る。発言をストリームに返さないスラッシュコマンドがあると断り続けるが、会話を止めれば解ける |

## フック

置き場所は種類で分ける。

| 種類 | 置き場所 | 環境に残るもの |
|---|---|---|
| 持つセッション | `query()` の `hooks`（コールバック）。利用者自身のフックは `settingSources` で今までどおり読む | 無い |
| 見るだけのセッション（既定） | 置かない。会話ログとセッション記録から状態を出す | 無い |
| 見るだけのセッション（任意） | 連携のプラグイン。http 型のフックで、durun-os のサーバーへ POST する | プラグイン 1 つ。`claude plugin` で入れて外す |

- 受け方は 3 つの口を 1 つの流れ（`HookEvent`）にまとめる。コールバック、ストリームの `hook_started` と `hook_response`、http 型のフックの POST。実物では、コールバックのフックはストリームに出ず、設定のフック（command 型）だけが `includeHookEvents` でストリームに出た。重なりは無いので、durun-os のフックはコールバックで、利用者のフックはストリームで数える。
- durun-os のサーバーが http 型のフックを受ける入口はすぐ空で返し、処理は後でする（不変条件 9）。サブエージェントからのもの（`agent_id` つき）は、本体のものと分ける。
- http で届いたものは手がかりとして扱い、状態を決めるのは握っているストリームと会話ログにする。端末のセッションは起動ごとのトークンを持てないので、この入口はループバックと Host の検査で守り、届いた内容だけでは送信や権限の答えを動かさない。
- 拡張の口は 2 段にする。1 段目は受けるだけの `hooks.on`（今回作る）。2 段目は Claude Code の動きを変えるもの（ツールを止める、文脈を足す）で、アプリの `parts.service` ができてからサーバー側の関数として足す。画面から答えを返す形にはしない（裏に回った画面は遅れるため）。

欠落の検知は「来るはずのフック」を別の事実から数えて照らす。

- 照らす組は 5 つ。起動（`init`）と SessionStart、ユーザーの発言の行と UserPromptSubmit、ツールの呼び出しと結果と PreToolUse・PostToolUse、ターンの終わり（`result`）と Stop、`compact_boundary` と PreCompact・PostCompact。
- 期限内に来なければ `expected` だけが増える。利用者のフックの失敗は `hook_response` の `outcome` と `exit_code` から `failed` と `lastError` に入れる。失敗は `error`、時間切れは `cancelled` で届く。`init` は compact と clear の後にも届くので、id が同じ `init` を新しい起動に数えない。
- `HookHealth.state` は、全部来ていれば `ok`、一部が欠けるか失敗すれば `degraded`、1 つも来なければ `silent`、置いていなければ `off`。見るだけのセッションでは、プラグインを入れているのに SessionStart が来ない会話を `silent` にする。プラグインより前に始まったセッション、`disableAllHooks`、`allowManagedHooksOnly` がここに入る。
- 人間への見せ方は 3 か所。会話の一覧と見出しに印を出す。状態が変わったときだけ通知を 1 回出す。コントロールパネルの「Claude Code との接続」に、種類ごとの数と最後の失敗の文を並べる。フックが欠けても動きは止めない。状態はストリームと会話ログから出し、フックは早く知るための手がかりにする。

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| Agent SDK のフックのコールバック | 設定のファイルを書かずにフックを足す |
| Dead man's switch（Healthchecks.io など） | 来るはずの知らせが来ないことを異常として扱う |
| durun-dashboard（避ける例） | 全セッションで毎回 curl を起動し、失敗しても再送せず気づけなかった |

### 新しく設計するもの

- 別の事実から「来るはずの数」を作って照らす仕組み。心拍だけでは、種類ごとの欠けが分からない。
- フックを状態の根拠にしない、という位置づけ。欠けたときに壊れるのは早さだけになる。

## アカウント

複数の Claude アカウントをセッションごとに使い分ける。材料は `D:\dev\claude-multi-account\`（以下「要点集」）と、Claude Code の文書の legal and compliance。規約の節を重く見て、**durun-os がトークンを読まず、書かず、保存せず、渡さない**形を先に決め、その中でできることを設計する。法的な判断はせず、当たりうる点を並べる。

| 案 | やり方 | durun-os とトークン | 同時に使える数 | 規約に当たりうる点 |
|---|---|---|---|---|
| A 置き場所を分ける | アカウントごとに空のディレクトリを作り、持つセッションの起動のときに `CLAUDE_SECURESTORAGE_CONFIG_DIR` でどれを読むかを渡す。サインインと更新は Claude Code がする | 触れない。ディレクトリを作って消すだけ | セッションごとに別 | 置き場所を durun-os が決めることを「保存」と読まれうる。文書に無い環境変数に頼る |
| B 入れ替える | 使用中の項目の `claudeAiOauth` を読み、退避先へ書き、差し替える（要点集 01） | 読み、書き、保存する | 1 つ。全セッションが 30 秒以内に追従する | 資格情報を「集める・保存する」に当たりうる。要点集 06 も、厳しく読めば当たりうると書いている |
| C トークンを渡す | 退避したトークンを、環境変数か `--settings` のファイルで子プロセスに渡す（durun-dashboard の方式） | 保存し、渡す | セッションごとに別 | 「保存する・仲介する」に当たりうる。5 案のうち、durun-os がトークンを扱う場面が最も多い |
| D 設定ごと分ける | `CLAUDE_CONFIG_DIR` をアカウントごとに分ける（文書にある変数） | 触れない | セッションごとに別 | A と同じ。履歴、設定、プラグインもアカウントごとに分かれる |
| E API キー | Console の API キーを秘密の保管庫（design.md「認証情報」）に置き、起動のときに環境変数で渡す | Claude.ai の資格情報を扱わない | セッションごとに別 | 文書が開発者に勧める形。料金は従量になる |

採るのは A で、E を任意で足せるようにする。B と C は durun-os に入れない。D は sandbox とテストの隔離に使う。

どの案にも共通して当たりうる点が 3 つある。

- 文書は Agent SDK を使う開発者に API キーを勧め、第三者の開発者が自分のアプリに Claude.ai のログインを載せることを認めていない。同じ文書は、利用者が改変していない Claude Code に自分のサブスクリプションでサインインすることは妨げないとし、プランの上限は Claude Code と Agent SDK の「個人の通常の使い方」を前提にするとも書く。durun-os を自分の PC で自分のアカウントにだけ使う間は後ろの記述に近く、ほかの人に配ると前の記述に当たりうる。
- 上限に達するたびに別のアカウントへ移る使い方は、「個人の通常の使い方」という前提から外れうる。
- Consumer Terms は認められない限り自動の手段によるアクセスを禁じている。使用量の API をスクリプトから呼ぶのはこれに当たりうる（要点集 06）ので、durun-os は呼ばない。

### 新しく設計するもの

- アカウントの表。durun-os は id、ラベル、種類、区分（仕事・個人など）、最後に見た身元を持つ。種類は「既定」（環境変数を渡さない。端末のいつものログイン）、「プロファイル」（A）、「API キー」（E）。
- 置き場所は durun-os のデータディレクトリの `accounts/<id>/` にする。人間が今使っている退避先（`~/.claude-accounts`）とは分ける。退避先は切り替えのたびに項目を消す決まりなので、同じ場所を使うと durun-os のログインが消える。
- サインインでは、置き場所を指した引数なしの対話の `claude` を durun-os の端末で開き、人間が `/login` する。サインインは Anthropic の画面で終わり、durun-os が知るのは端末のプロセスが終わったことだけで、身元はそのアカウントで初めて会話を起動したときに覚える。サインアウトも人間が `/logout` する。
- `/login` で今のログインを失わない仕組み（要点集 03）は要らなくなる。A では置き場所が別なので、足したアカウントへのサインインがほかのログインを上書きしない。既定の項目に対する端末の `/login` は今までどおり上書きするが、durun-os は既定の項目に触れず、守りもしない。フックを足さないので、「環境に置くもの」と「フック」の節の決まりは変わらない。
- 身元は持つセッションを起動したついでに `accountInfo()`（`email`、組織の uuid の `organization`、`subscriptionType`。最初の送信の前から返る）で聞いて覚える。聞き直すのは起動、resume、認証の失敗、上限の知らせのときで、身元を読むためだけの起動はしない。覚えている身元と違えば会話に印を出し、次の送信を `held` にして人間に確かめる。既定のアカウントは、外のスクリプトが入れ替えることがあるため。見分けるキーはメールと組織の組にする。
- 排他（要点集 05）。入れ替えをしないので、資格情報のロックは持たない。サインイン中の置き場所でセッションを起動しないことだけを、サーバーの中で守る。
- 起動の環境変数は `driver` の 1 つの関数で作る。`CLAUDE_CODE_OAUTH_TOKEN`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN` を外してから、選んだアカウントの分だけを足す。環境変数のトークンは資格情報の項目より優先されるため。
- テストの隔離（要点集 05）。`pnpm sandbox` と自動テストは `CLAUDE_CONFIG_DIR` と `CLAUDE_SECURESTORAGE_CONFIG_DIR` の両方を一時ディレクトリへ向ける。実体のパスが本物の置き場所なら、走る前に止める。Mac では偽の `security` を PATH の先頭に置き、呼ばれなかったことを確かめる。この守りは `claude-link/platform` のテスト用の関数に置く。
- `--settings` のファイル（session-sdk-lessons.md「bg セッションごとの --settings ファイルが溜まる」）は作らない。A は環境変数 1 つで済むので、ファイルが溜まらず、同じトークンが 2 か所に並ぶこともない。

```ts
export type Account = {
  id: string; label: string; kind: 'default' | 'profile' | 'apiKey'; group?: string;
  /** Claude Code に聞いた身元。聞けていなければ無い。 */
  identity?: { email?: string; organization?: string; plan?: string; seenAt: number };
  /** ストリームに出た上限の知らせ。動いていないアカウントは最後に見た値。 */
  limit?: { state: 'ok' | 'warning' | 'reached'; utilization?: number; resetsAt?: number; seenAt: number };
  /** 足したアカウントのログインの様子。無ければ、身元を確かめた後。 */
  login?: 'needed' | 'open' | 'unchecked';
};
// Conversation に account（Account の id）を、Op に 'switchAccount' を、Item の kind に 'account'（区切り）を足す。
// SessionsHost に accounts.list と accounts.watch を足す。
// SessionsControl の start の opts に account を足し、switchAccount(id, account)、addAccount、loginAccount、removeAccount を足す。
```

アプリにはトークンも置き場所のパスも渡さない。

#### 使用量

アカウントごとに、5 時間と 7 日の区分の使用量を覚え、タスクバーの通知領域に出す（`server/src/accountUsage.ts`、`system/src/usage.ts`、`shell/src/UsageTray.tsx`）。使用量はアカウントの値で、会話やコンテキストの値ではないため、置き場所は通知領域にする。

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| 値の出どころ | ストリームの `rate_limit_event` だけ。1 回の知らせは 1 区分を運び、`utilization` は省かれることがある。片方の区分や、割合の無い行が出る | — |
| 単位 | `utilization` は 1 を上限とする小数として扱う。公開の型に単位の記載は無く、本物では未確認 | — |
| 覚え方 | `accounts.db` の表 `account_usage`。割合の無い知らせは、同じ枠なら前の割合を聞いた時点のまま残し、枠が替われば捨てる。身元が変わったら捨てる | — |
| 表示 | 使用率、リセットの時刻、聞いた時点。上限に達した知らせは「上限」と出し、割合は推測しない。リセットの時刻を過ぎた値は出さない | Claude Code の statusline、durun-dashboard |

#### 実装で決めたこと（単位 J）

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| profile の置き場所を指す変数 | `CLAUDE_SECURESTORAGE_CONFIG_DIR`（案 A）。`CLAUDE_CONFIG_DIR` は会話ログの場所まで分かれ、別のアカウントで同じ id を resume できなくなるので、テストと sandbox の隔離にだけ使う | 要点集 04 |
| 表の置き場所 | `accounts.db`（会話の表とは別のファイル）。会話ごとのアカウントは `segments` ではなく `conversation_accounts` の列に持つ。`segments` の主キーは session id なので、同じ id のまま移ると行を足せないため | AWS CLI の名前付きプロファイル（既定と名前付きを並べる） |
| 既定のアカウント | id は `default`、ラベルは「既定」。いつも表にあり、消せない | ブラウザの既定のプロファイル |
| 身元の照合 | メールは大文字小文字を区別しない。片方しか聞けていない項目は比べない。違えば覚え直さず、会話に理由を出して送信を `held` にする。人間が確かめるのは、同じアカウントへの `switchAccount` を `confirm: true` で呼ぶこと。画面で見た身元を `identity` に渡し、今届いている身元と違えば断る。覚えている身元でログインし直しても解ける | 要点集 02 |
| 身元違いの印 | 会話の表の `mismatched_identity` に残し、サーバーを起こし直しても送信を止めたままにする。解けるまで、引き継ぎ、分岐、分岐での rewind、`context start` を断る（写した先は違いを知らないまま送るため） | — |
| 身元を確かめる画面 | 会話の葉の、待たせている送信の上の「アカウントの確認」。覚えている身元と届いた身元を並べ、「このまま続ける」（送り先の身元、待たせている件数、同じアカウントのほかの会話にも覚え直しが及ぶことを確認の窓に出し、既定のボタンは「やめる」）か、別のアカウントへ「替える」（区分をまたぐときだけ確認の窓）。要対応では「答え待ち」に出し、行は会話へ飛ぶだけ。MCP の命令からは呼べない（`apps/session-chat/src/identity.tsx`） | — |
| 上限 | `rate_limit_event` の `rejected` だけを上限とし、`resetsAt`（秒）を ms に揃えて覚える。戻る時刻を過ぎたら止めない。止めた送信は、切り替えか次の知らせで流す | Claude Code の表示（5 時間・7 日の区分を `kind` に残す） |
| 区分 | 区分の無いアカウントも 1 つの区分として扱い、区分の無いものとあるものの間の移動も確かめる | |
| 別のアカウントで続ける | `switchAccount` は値（`SwitchAccountResult`）で返す。ターンの途中は断り、区分をまたぐときは `confirm: 'crossGroup'` を返す。止まり終えを 10 秒待ち、履歴に `account` の区切りを入れ、次の送信で同じ id を新しいアカウントで resume する。起動に失敗しても既定で代わりに起動せず、送信を `failed` にする | 要点集 04 |
| 書く口の名前 | `SessionsControl` は `addAccount`・`loginAccount`・`removeAccount`。画面側で `SessionsHost` と重ねるので、読む口の `accounts` と名前を分ける | |
| テストの隔離 | `pnpm test` は `scripts/test-env.mjs` を先に読み、2 つの変数を一時ディレクトリへ向けてから `platform.isolationProblem` で実体のパスを確かめる。sandbox は資格情報の置き場所を設定と同じ一時ディレクトリへ向ける | 要点集 05 |

#### 足す・ログインする・外す

画面はコントロールパネルの分野「アカウント」（`apps/control-panel/src/accounts.tsx`）で、サーバーの口は `server/src/accountsHttp.ts`。MCP の命令からは呼べない。先行事例は durun-dashboard の `Accounts.tsx` で、名前で足す・一覧から外す形を採り、トークンを貼らせる形は採らない。

| 点 | 決めたこと |
|---|---|
| 一覧 | 名前、区分、覚えている身元、ログインの様子、使用量 |
| 足す | 名前と、任意の区分。同じ名前は画面で断る。空の置き場所を作る |
| ログイン | `loginAccount` が置き場所を指した端末を開き、画面は端末の葉を開く。開いている端末があれば、それを出す。画面は認証情報を受け取らない |
| 端末が開いている間 | そのアカウントで会話を起動せず、送信は待たせる。端末を終えると流す。外すのも断る |
| ログインの様子（`Account.login`） | 端末を開いた事実と、会話で身元を聞けた時刻だけで決め、認証情報は読まない。`needed`（未ログイン。端末を開いたことも身元を聞いたことも無い）、`open`（ログインの途中）、`unchecked`（未確認。端末を開いた後に身元を聞けていない）。無ければ確認済み。既定と API キーには付けない |
| 外せないとき | 既定のアカウント、ログインの端末が開いている間、使っている会話があるとき（件数と題名を出す。アーカイブ、ゴミ箱、引き継ぎ済みの会話は数えない）。使っている会話を黙って既定へ移すと区分をまたぐので、移さない |
| 外す | 確認の窓を挟み、既定のボタンは「やめる」。置き場所は空のときだけ消し、中身があれば残して、人間が消す場所を画面に出す。ログアウトはしない |
| 会話のアカウントを替える | 会話の見出しのアカウントの表示を押すと欄が開く。替えられない間も開き、理由を文で出す。区分をまたぐときは確認の窓。部品は「アカウントの確認」の欄と共有する（`apps/session-chat/src/accountSwitch.tsx`） |

残り: API キー（保管庫が無いので起動は断る）、足した後に名前と区分を変える操作（「既定」には区分を付けられない）、Mac で `/logout` せずに外すとキーチェーンに項目が残りうること、ログインの端末の claude が会話の一覧に「見るだけ」で出ないかの確かめ、ディレクトリごとに使ってよい区分、履歴の `account` の区切りはサーバーを起こし直すと消える（会話ログに無いため）、Mac の偽の `security`。

### セッションとアカウントの結び付き

- `segments` にアカウントの id を持つ。会話の見出しと一覧に、ラベルと区分を出す。見るだけのセッションは「既定」と出し、身元は「分からない」と出す。
- resume は最後に使ったアカウントで、fork と分岐での rewind は元の会話と同じアカウントで起動する。変えるのは `switchAccount`。
- 使用量はストリームの `rate_limit_event`（`status`、`utilization`、`resetsAt`、`rateLimitType`）と、フックの `StopFailure` の `rate_limit` から出す。分からないものは「分からない」と出す。
- 上限に達した会話への送信は、理由を付けて `held` にする。「別のアカウントで続ける」は人間の操作でだけ動かす。手順は次のとおり。
  1. ターンの終わりを待つか、割り込む。
  2. プロセスを止め、止まり終えたことを確かめる。
  3. 別のアカウントの環境変数で、同じ id を `resume` する。
  4. `segments` に足し、履歴にアカウントが変わった区切りを入れる。

| 「別のアカウントで続ける」の危うさ | 扱い |
|---|---|
| 会話の全文が、別のアカウントの契約の下で送られる。個人のプランに移すと、業務のコードが Consumer Terms の対象になる（要点集 06） | 区分をまたぐときは必ず人間に確かめる。ディレクトリごとに、使ってよい区分を決められるようにする |
| 上に挙げた規約の点 | 自動では切り替えない。別のアカウントでの起動に失敗しても、元のアカウントで代わりに実行しない（要点集 04） |
| 文脈を頭から読み直すので使用量が増える。思考の署名などが別の組織で通るかは確かめていない | まだ確かめていない（「確かめたこと」の残り）。通らなければ、fork か compact をしてから移す |
| 動いたままのセッションは、前の組織の設定（managed settings など）を持ち続けることがある | 必ず再起動を挟む。A は起動のときに選ぶので、再起動が前提になる |

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| 要点集 04 | `CLAUDE_SECURESTORAGE_CONFIG_DIR` で Claude Code 自身に読み書きさせる。環境変数のトークンを外す。失敗しても別のアカウントで代わりに実行しない |
| 要点集 02 と 05 | メールと組織の組で見分ける。テストは 2 つの変数を一時ディレクトリへ向け、本物なら止める |
| ブラウザのプロファイル、AWS CLI の名前付きプロファイル | ログインを置き場所ごとに分け、既定と名前付きを持ち、起動のたびにどれを使うかを選ぶ |
| durun-dashboard（避ける例） | 追加のアカウントのトークンを `--settings` のファイルで渡し、ファイルが溜まった |

## durun-os の端末

持つセッションは入出力を durun-os が握るので、そのままでは人間が TUI で直に操作できない。durun-os が端末の葉を持ち、会話を「durun-os の端末で続ける」ことができるようにする。Claude Code の新しい機能に durun-os がまだ対応していないときの逃げ道になる。

会話ごとに「書き手」を 1 つだけ持つ。書き手は `sdk`（持つセッションのプロセス）、`terminal`（durun-os の端末の TUI）、`none`（止まっている）のどれかで、会話の表に PID と開始時刻と一緒に書く。

```mermaid
stateDiagram-v2
  none --> sdk: 送信か操作で resume
  sdk --> none: 止まり終えたことを確かめた
  none --> terminal: 端末で続ける
  terminal --> none: TUI が終わったことを確かめた
```

- **同じ会話ログに 2 つのプロセスが書かない保証**。2 つの `--resume` を同時に走らせた実物では、行は欠けなかったが、会話が葉を 2 つ持つ枝に分かれた。これを防ぐ。書き手を変えられるのは `none` を経るときだけにする。`none` に戻すのは、表にある PID と開始時刻のプロセスがいないことを確かめた後に限る。起動は `driver` の 1 つの関数だけが行い、表の書き手が `none` のときにだけ通す。サーバーを起こし直したときは、表のプロセスの生死を確かめてから `none` に戻す。
- **端末で続ける**。ターンの終わりを待つか割り込み、SDK のプロセスを止めて `none` にしてから、端末のプロセスとして `claude --resume <id>` を起動する。列に残っている送信は理由「端末で操作中」を付けて `held` にする。
- **端末の間**。会話は見るだけの経路で追い続ける。履歴は会話ログの追記から、状態はセッション記録とフックから出す。TUI は `--resume` しただけで会話ログに行を足す（実物で 7 行）ので、端末へ移した直後の追記をターンに数えない。`can.send` と `can.answer` は偽にし、理由に「端末で操作中」を入れる。権限の確認には人間が端末で答える。
- **端末の中で id が変わる操作**（`/clear`、`/branch`、`/resume`）は、端末のプロセスに渡したフックの `SessionStart` と、その PID のセッション記録で受ける。`clear` は同じ会話に連ね、`fork` は新しい会話を作って端末をそちらへ結び直す。別の会話を `/resume` したときも端末を結び直し、その会話の書き手がすでに `sdk` なら、人間に知らせて SDK の側を止める。
- **持つセッションへ戻す**。人間が TUI を終える（`/exit`）か、「端末を終える」を押す。プロセスがいないことを確かめて `none` にする。その時点では SDK を起動しない。待たせていた送信があれば、それを流すために `resume` する（「起動に頼らない読み」）。
- **アカウント**。端末のプロセスも、持つセッションと同じ関数が作る環境変数で起動する。`CLAUDE_SECURESTORAGE_CONFIG_DIR` が同じなので、端末へ移ってもアカウントは変わらない。アカウントを足すときのサインインも、この端末で行う。
- **フックと MCP**。端末のプロセスには起動の引数 `--settings` と `--mcp-config` に JSON の文字列で渡す。ファイルを作らないので、環境に何も残さない（command 型のフックと MCP で通ることを確かめた。http 型はまだ）。フックは http 型で、URL に会話の id を入れる。引数で渡せなければ、会話ログとセッション記録だけで追う（「フック」の節の、見るだけのセッションの既定と同じ）。
- **素の端末**。同じ葉でシェルも開ける。人間がそこで自分で `claude` を起動したものは、見るだけのセッションとして扱う。

### 葉とプロセスの分け方

- 端末の葉は sdk の契約の上のアプリ（`apps/terminal`）にする。システムの葉にはしない。design.md がターミナルを「独自の描画」のアプリとして置いているのと、`session-chat` から Intent（`{ action: 'view', type: 'terminal', target: <端末の id> }`）で開けば足りるため。
- 端末のプロセスはサーバーが持つ（node-pty。Windows の Node 24 で、`claude --resume` の起動、出力、`/exit` での終了を受け取れた）。アプリは新しい capability `pty` でつなぐ。葉は表示とキー入力だけを受け持つ。
- 葉を休ませる仕組みとは、葉が `dispose` されてもプロセスを生かしておくことで合わせる。`apps/terminal` は `keepAlive` を宣言しない。サーバーは端末ごとに出力の末尾（目安 1MB）を持ち、葉が戻ったらそれを流し直してから続きをつなぐ。TUI は大きさの通知を受けると描き直すので、つないだ直後に大きさを送る。
- 端末は任意のコマンドを実行できるので、`pty` を宣言できるのは `apps/terminal` だけにし、MCP の命令には端末へ書く操作を出さない。

```ts
export type PtyInfo = { id: string; title: string; conversation?: ConversationId; cwd: string; alive: boolean; exitCode?: number };
export type PtyHost = {
  list: () => Promise<PtyInfo[]>;
  /** conversation を渡すと、その会話を端末で続ける。省くとシェルを開く。 */
  open: (opts: { conversation?: ConversationId; cwd?: string; cols: number; rows: number }) => Promise<PtyInfo>;
  /** 覚えている出力の末尾を先に流し、続きを渡す。解除は dispose のときにシステムがする。 */
  attach: (id: string, on: { data: (chunk: string) => void; exit: (code: number) => void }) => Unwatch;
  write: (id: string, data: string) => void; resize: (id: string, cols: number, rows: number) => void; kill: (id: string) => Promise<void>;
};
// Conversation に writer（'sdk' | 'terminal' | 'none'）と terminal（端末の id）を足す。
// SessionsControl の release は opts を { to: 'terminal' | 'external' } にする。external は OS の端末で開く。
```

### 先行事例（採るもの）

| 事例 | 採るもの |
|---|---|
| VS Code の統合ターミナルと pty host | 端末のプロセスを画面と別のプロセスに持たせ、画面が戻ったら出力を流し直してつなぐ |
| tmux の attach と detach | 画面を閉じてもプロセスは生き、つないだ直後に大きさを送って描き直させる |
| VS Code の Claude Code 拡張 | 拡張の画面と端末の `claude --resume` の間で、同じ会話を行き来する |
| git の `index.lock`、Kubernetes の Lease | 書き手を 1 つに決め、持ち主がいないことを確かめてから渡す |

### 新しく設計するもの

- 会話ごとの書き手の表と、`none` を必ず経る受け渡し。SDK と TUI のどちらも同じ 1 つの関数から、同じ環境変数で起動する。
- 端末の間も会話を同じ画面で追い、送信欄だけを止める見せ方。端末と `session-chat` を並べて開ける。端末のプロセスへ、フックと MCP を引数の JSON で渡す形。

### 実装で決めたこと（単位 K）

| 点 | 決めたこと |
|---|---|
| 書き手の表 | `conversations.db` の表 `writers`（会話、種類、PID、開始時刻、端末の id）。行が無ければ `none`。受け取りは `none` のときだけで、確かめと書き込みの間に await を挟まない（`server/src/writers.ts`）。`sdk` は起動の直前に置き、exit が届いたら外す。`terminal` は node-pty の PID と一緒に置き、端末の exit で外す |
| 起こし直し | 表の PID がシグナル 0 で居なければ `none` に戻し、durun-os の端末で続けていた会話は持つ会話へ戻す。居れば書き手のまま残し、引き取りは PID の止まり終えを OS に待たせてから通す。`sdk` の行は PID を持たない（driver が口を出していない）ので、起こし直すと外す |
| 出力の流し直し | 資源 `pty/<id>` に載せる。全量は覚えている末尾（1M 文字、行の途中から始めない）で、差分は 8 ミリ秒ごとにまとめた続きと終わり。全量はまだ差分で流していない分を除いて返し、二重に描かない。葉は全量を受けるたびに画面を消して描き直す（`PtyListener.reset` を sdk に足した） |
| 入力 | キー入力と大きさは HTTP（ホストの link を通す）。追い越さないよう、端末ごとに前の要求が終わってから次を送る |
| ターン | 端末へ移す直前の履歴の項目を印にし、端末を終えたとき、印の後に足された人間の発言だけをターンに数える。0 なら会話の `updatedAt` を動かさない（開いて閉じただけで一覧の先頭へ上げない） |
| 端末の間の会話 | 見るだけとして出し、`writer: 'terminal'` と `terminal`（端末の id）を付ける。送信・答え・引き取り・2 つ目の端末は理由「端末で操作中」で断る。送信は `held` にせず断る（F の「端末で続けた会話」と揃える） |
| 端末を終えたとき | 書き手を `none` にして持つ会話へ戻す。SDK は起動せず、次の送信で `resume` する |
| 端末のアカウント | 持つセッションと同じアカウントで開く。環境はどちらも `claudeEnv`（中身はアカウントの `launchEnv` に会話の id を足したもの）で作る。選んだアカウントで起動できなければ既定で代わりに開かず断る。端末の間の会話の `account` は持つ会話のアカウントを出す（外の端末は既定と出す） |
| 素の端末 | Windows は `COMSPEC`（既定 cmd.exe）、Mac と Linux は `SHELL` のログインシェル。開く場所の既定はホーム。書き手の表には載せない |
| `pty` を持てるアプリ | 宣言に加えて、アプリの id が `terminal` のときだけシステムが渡す |
| 葉 | 開き直したとき Intent の端末が残っていればつなぎ、消えていれば一覧から選ばせる。会話を続けている端末も一覧に並ぶ。xterm.js の CSS はパッケージの外の CSS を読めないので、アプリの中に写した |
| フックと MCP | `terminalCommand` が `--settings`・`--mcp-config` を JSON で渡す口を持つが、今は何も渡さない。持つセッションに渡しているフックはコールバックで、端末へ写せる http 型の受け口がサーバーにまだ無いため |
| まだしないこと | 端末の中の `/clear`・`/branch`・`/resume` で id が変わったときの結び直し（SessionStart が引数のフックで届くか未確認） |

## 環境に置くもの

durun-os が利用者の環境に置くものは、次の 3 か所に収める。置くものが事前に分かるので、記録も専用の外し方も要らない。決めた範囲の外には足さない。範囲の中でも、むやみに足さない。

| 置き場所 | 置くもの | 外し方 |
|---|---|---|
| (a) `~/.durun-os/`（`DURUN_OS_DATA_DIR`） | 会話の表、送信の列、索引、トークン、設定、ホストの保存先（`electron/`。レイアウト・秘密・ブラウザペインのパーティション）、足したアカウントの置き場所（`accounts/<id>/`。`CLAUDE_SECURESTORAGE_CONFIG_DIR` が指す） | ディレクトリを消す |
| (b) Claude Code のプラグイン 1 つ（`session-link`） | フックの入口 1 つと、MCP の登録だけ。拡張はこの入口から呼ぶ | `claude plugin uninstall session-link` |
| (c) 持つセッションと durun-os の端末への起動の引数（`--settings`・`--mcp-config`、SDK のオプション） | MCP のツールとフック。起動のたびに渡す | 何も残らない |

- 例外は足したアカウントのログイン。OS の資格情報の保管庫（Mac は Keychain、Windows は資格情報マネージャー）に、Claude Code が項目を作ることがある。置き場所はアカウントの表から事前に分かるので、消すときは先に各アカウントで `/logout` して Claude Code に消させ、その後で (a) を消す。
- (b) は任意で、見るだけのセッションに状態を早く届けたいときだけ入れる。フックを足したくなったら、プラグインに足さず、入口の先のサーバー側の関数として足す。
- 持つセッションの会話ログ（`~/.claude/projects`）は Claude Code が書くもので、durun-os が足したものではない。残す。`claude --resume` で続けられる。
- 足さないもの: `~/.claude/settings.json` の書き換え、既定の資格情報の項目への読み書き、statusLine、全セッションに載る MCP の登録、`crossSessionInbound` の設定、`--bg` のジョブ。
- SDK の `renameSession` と `tagSession` は会話ログに書き込むので使わない。利用者の付けた情報は durun-os の側に持つ。

先行事例は VS Code の拡張（1 つのディレクトリに収まり、消せば消える）と Homebrew の keg（置き場所が 1 つで、外すときに探さない）。避ける例は durun-dashboard（`settings.json` を直接書き、控えのファイルとセッションごとの設定ファイルが残った）。新しく設計するものは次の 1 つ。

- 「起動のたびに渡す」を唯一の足し方にする。`resume` のたびに渡し直すので、渡す内容は会話の表から毎回組み立てる。

実装で決めたこと: ホストの保存先（Electron の `userData`。レイアウトの木、設定、暗号化した秘密、ブラウザペインのパーティション）は `~/.durun-os/electron/` に置く。`app.setPath` は app ready より前に呼び、`DURUN_OS_USER_DATA` を付けたときはそちらが勝つ。

既定の旧い場所（`%APPDATA%` など）に値がある人は、新しい場所がまだ無いときだけ `workspace/` と `Partitions/` を初回起動で一度コピーする（VS Code が旧い保存先を残して新しい場所へ移すのと同じく、元は消さない）。一時の名前へ書いてから置き換え、失敗しても元は残して新しい場所は空で始める。秘密の暗号化は OS のユーザーに結びつくので、コピーしても読める。

## OS の差

`claude-link` の `platform` に閉じ込め、ほかでは `process.platform` を見ない（不変条件 13）。

| 閉じ込めるもの | Windows | Mac |
|---|---|---|
| Claude Code の設定の場所、会話ログのディレクトリ名の作り方 | ドライブ文字と `\` を含むパスから作る | `/` のパスから作る |
| プロセスの生死と開始時刻 | Win32 の問い合わせ | `ps` |
| 子プロセスごとの停止 | `taskkill /T /F` | プロセスグループへのシグナル |
| ファイルの監視と置き換え | 置き換え途中の `EPERM` を再試行する | そのまま |
| データディレクトリ | `%APPDATA%` | `~/Library/Application Support` |
| 端末のプロセス（node-pty） | ConPTY | forkpty |
| OS の端末で続ける | Windows Terminal か既定の端末 | Terminal.app |

- それぞれを、入力を渡せる関数にする。Mac の実装も Windows の上で、作ったパスと出力の文字列を渡してテストする。
- フックは http 型とコールバックだけなので、シェルの差（Git Bash の `$PPID`、cmd.exe の `headersHelper`）は出ない。

先行事例は durun-dashboard の `platform.ts`（集め方を採る）。新しく設計するのは、全 OS の実装を 1 つの OS でテストできる形にすること。

## 非公開の仕様に頼る部分

| もの | 頼るか | 閉じ込める場所 | 壊れたら |
|---|---|---|---|
| 会話ログ（JSONL）の形式 | 頼る。読むだけ | `claude-link` の `transcript` | 読めない行は `unknown` の項目として出し、数を診断に出す。全体が読めなければ、SDK の `getSessionMessages` に切り替える（遅いが公開） |
| セッション記録（`~/.claude/sessions/<pid>.json`） | 頼る。見るだけのセッションの生死と状態だけ | `claude-link` の `platform` | 状態を `unknown` にし、引き取りの前に人間に確かめる |
| `CLAUDE_SECURESTORAGE_CONFIG_DIR` の挙動 | 頼る。足したアカウントを使うときだけ | `claude-link` の `driver`（起動の環境変数を作る関数） | `accountInfo()` の身元が違うことで気づく。そのアカウントでの起動を止め、既定のアカウントだけで動かす |
| 資格情報の項目の場所と形、30 秒ごとの読み直し、使用量の API、受信ソケット、peerToken、supervisor の制御ソケット、`control.key`、`pipe.key`、`roster.json` | 頼らない | — | — |

- 起動のたびに Claude Code のバージョンを読み、確かめたバージョンの範囲の外なら、コントロールパネルに「確かめていないバージョン」と出す。動きは止めない。
- 持つセッションの発言、操作、権限の答えは、どれも公開の手段だけで動く。非公開の形式が壊れても、失うのは過去の履歴の速い読みと、見るだけのセッションの表示にとどまる。

## session-sdk-lessons.md の課題との対応

| 課題（session-sdk-lessons.md） | 防ぐ設計 |
|---|---|
| サブエージェント待ちを作業中と誤判定、裏の shell や Monitor が実行中のまま、状態の判定がヒューリスティック頼み | 持つセッションの状態はストリームの `result` と通知で決める。見るだけのセッションでは `unknown` を許す |
| AskUserQuestion が出ない、回答した質問が二重に出る | `canUseTool` で受け、`toolUseId` の 1 つで照合する |
| `-p` や SDK の実行が一覧にあふれる | 一覧は会話の表から出す。見るだけのものは `entrypoint` で人が追うものに絞る |
| 同じ sessionId のファイルが複数 | PID と開始時刻の組で 1 つに決める |
| 裏の処理があるセッションを止めてしまう、休止で要対応が消える | 送信のために止める道と、自動の休止を持たない。`pending` は答えるまで残す |
| 再開で複製、stop 直後の resume で複製、フラグ付き resume で複製 | `--bg` を使わない。再開は止まり終えを確かめてから。id は起動の前に決める |
| worktree で会話ログの場所が変わる | 場所は `segments` に持ち、ログのある場所でだけ書き換える |
| `/clear` 直後や `-p` の呼び手が分からない、Windows で MCP の呼び手の PID が届かない | MCP の URL に会話の id を入れる |
| 巻き戻して送るターンを止められない | rewind も同じ `query()` で動かすので `interrupt()` が効く |
| `/clear` や compact で利用者の情報を引き継がない | 情報は会話に付け、id は列で持つ |
| 起動し直した直後に全要求が止まる、補完や検索で固まる、Windows で要約が残らない | 末尾から読む。索引はワーカーで作り、読み進めるたびに位置を保存する |
| スナップショットが遅い | 更新時刻と大きさが同じなら読まない。一覧は `getSessionInfo()` から出す |
| 届け方が 6 通り、受信ソケットの発言が別セッション扱い、Windows で届いたと偽る | 届け方は 1 通り。受信ソケットを使わない |
| 作業中の bg への送信、`/compact` が効かない | ストリーミング入力に流す。スラッシュコマンドは発言の先頭に書く |
| 確認待ちに返信すると答えになる | 答えの口を分け、発言は `held` で待たせる |
| 再起動で本文が消える、二重に届く、claude が起動しないまま正常終了 | 送信の列を保存し、`uuid` で会話ログと照らす。届いたと決めるのはストリームか会話ログだけ |
| 送信の API が遅い、サーバーが混むとフックが詰まる | 列に入れた時点で応答を返す。フックは持つセッションではコールバック、http はすぐ返す |
| PermissionRequest で `-p` やサブエージェントが止まる | 権限は `canUseTool` で受け、フックでは答えない |
| フックを足す前に始まったセッション、取りこぼしを補えない、サブエージェントからもフックが来る | フックを状態の根拠にしない。欠けは `HookHealth` に出す。`agent_id` つきは分ける |
| フックの PID が 1、子プロセスが残る、名簿の読みが衝突、OS の判定が散らばる | シェルを経ない。`platform` に集める。名簿は読まない |
| 全セッションで毎回 curl、全セッションのツールが増える、`settings.json` を書く、設定ファイルが溜まる | 起動のたびにオプションで渡す。置く場所は「環境に置くもの」の 3 か所に収める |
| 追加のアカウントのトークンを `--settings` のファイルで渡す | トークンを渡さない。置き場所を環境変数で指し、Claude Code に読ませる |
| 非公開の仕様への依存 | 会話ログ、セッション記録、資格情報の置き場所を指す環境変数の 3 つに絞り、`claude-link` に閉じ込める |
| 端末のセッションに止める・compact・承認を渡す経路がない | 外からはできないと決め、引き取りで持つセッションにする。durun-os の端末では人間が直に操作する |
| 読むたびに claude を起動していた（session-sdk-lessons.md に無い。一覧の `claude agents --json` は `deliver.ts:352`、使用量の `get_usage` は `haiku.ts:198`、題名と要約の `claude -p` は `haiku.ts:97`） | 読む経路は起動しない。起動のついでに覚えた値を返し、題名は `getSessionInfo()` の `summary` と `firstPrompt` から出す |
| サーバーに認証がない | 起動ごとのトークン（design.md「ローカルの守り」）。http で届いたフックは手がかりとしてだけ使う |

## 実装の順番

0. **確かめ**。済んだ。結果は下の「確かめたこと」にまとめた。残りはそこに挙げたものだけ。
1. **縦に通す 1 本**。`apps/session-chat` から新しい持つセッションを始め、発言を 1 つ送り、返事が書き途中のまま流れ、サーバーを起こし直しても履歴が出るまで。通るもの: sdk の型（`Conversation`、`Item`、`start`、`send`、`history.page`、`history.watch`）、`claude-link` の `driver` と `transcript` の最小、会話の表、資源 `conversations` と `conversation/<id>`。
2. **並べて作れるもの**。1 本目で口が決まった後は、次の単位で別々に任せられる。

| 単位 | 中身 | 触る場所 | 先に要るもの |
|---|---|---|---|
| A 索引 | 索引、ページ送り、枝分かれ、compact の境界。実物から作った小さな会話ログでテスト | `claude-link/transcript` | 1 |
| B 送信の列 | 状態の保存、`uuid` の照合、再起動の突き合わせ | `server` | 1 |
| C 答え | `canUseTool`、`Pending`、`answer`、`held` | `claude-link/driver`、`server` | 1 |
| D 操作と同一性 | compact、clear、fork、rewind、`segments`、情報の写し | `claude-link/driver`、`server` | A |
| E フック | 3 つの口のまとめ、来るはずの数の照合、`HookHealth` | `server`、`claude-link/driver` | 1 |
| F 見るだけ | 一覧、状態、引き取り、OS の端末で続ける | `claude-link/platform`、`server` | A、G |
| G OS の差 | `platform` の Windows と Mac の実装とテスト | `claude-link/platform` | 1 |
| H 環境に置くもの | 置き場所を 3 か所に収める決まり、連携のプラグイン `session-link`（任意。後で作る） | `server` | E |
| I 画面 | `session-chat` の一覧、履歴、送信欄、答えの画面、フックの印 | `apps/session-chat` | 1（型だけ） |
| K 端末 | 端末のプロセス、出力の流し直し、書き手の表と受け渡し、capability `pty`、`apps/terminal`（xterm.js） | `server`、`sdk`、`apps/terminal` | 1、F、G |
| J アカウント | アカウントの表、起動の環境変数、身元の照合、別のアカウントで続ける、テストの隔離 | `claude-link/driver`、`claude-link/platform`、`server` | 1、G |

2 つ以上の単位が同じリポジトリを書くので、それぞれ別の worktree で進める。A・B・C・E・G・I は 1 の直後に同時に始められる。縦の 1 本は既定のアカウントだけで通し、会話を開いただけではプロセスが起動しないことをテストに入れる。

## 確かめたこと

人間が実物で走らせた（2026-12-06、Windows、SDK 0.3.337、Claude Code 2.1.337、Node 24.15）。確かめのスクリプトと出力の全体は、捨てる前提で作ったのでリポジトリに置いていない。

| 項目 | 結果 | 設計への影響 |
|---|---|---|
| 発言の `uuid` と `sessionId` | 付けた `uuid` が、ストリーム（`isReplay`）と会話ログに同じ値で出た。`sessionId` は起動の前に決められた。`--replay-user-messages` は既定で付かない | 送信の照合は設計どおり。`extraArgs` で足す。`sessionId` は `resume` と一緒に渡せない |
| `/clear` | `conversation_reset` の後に新しい id の `init` が届き、会話ログは別のファイルになった | 同じ会話に id を連ねる。設計どおり |
| `/compact` | id は変わらない。`init` がもう一度届く。`compact_boundary` の uuid はストリームと会話ログで同じ | id の列は増えない。id が同じ `init` を起動に数えない |
| `resumeSessionAt` | 同じ id、同じファイルで、戻った先が子を 2 つ持つ枝になった | 推測が当たった。その場の rewind を出す |
| fork | `query()` の `forkSession` は新しい id と新しいファイルを作り、元は変わらない。関数の `forkSession()` は起動せず 12 ミリ秒で、uuid を振り直し、undo の履歴を写さない | fork は関数で作る。分かれ目を両側の id で覚える。fork より前へのファイルの rewind は断る |
| SDK と CLI の行き来 | どちら向きも、同じ id で同じ会話ログに続いた | 引き取りと「端末で続ける」は設計どおり |
| フック | コールバックは呼ばれ、ストリームには出ない。設定の command 型は `hook_started` と `hook_response` が出て、失敗は `outcome: error` と `exit_code`、時間切れは `cancelled`。`--settings` と `--mcp-config` は JSON の文字列で通った | 口の重なりは無い。健全性は `outcome` で数える。端末へは引数で渡せる |
| 読む関数 | 起動は 0。`listSessions({ dir })` だけ git を 1 回起動した。`getSessionInfo` は 2 ミリ秒。`getSessionMessages` は 313MB で約 0.5 秒で、`limit` を付けても同じ | 推測が外れた点。一覧は索引ではなく SDK の関数で出す。`dir` を付けない。ページ送りは索引で読む |
| 身元と上限 | `accountInfo()` は最初の送信の前から `email`、`organization`（uuid）、`subscriptionType` を返す。`initializationResult()` に `pid` と `commands`。`rate_limit_event` に `status`、`utilization`、`resetsAt` | 見分けるキーは設計どおり。PID を公開の口から取る。使用率を出せる |
| 同時の書き込み | 2 つの `--resume` で行は欠けず、葉が 2 つの枝になった | 推測が外れた点。書き手を 1 つにする理由を「欠ける」から「黙って枝に分かれる」に直した |
| node-pty | Windows で、起動、出力、`/exit` での終了（終了コード 0）を受け取れた。`--resume` だけで会話ログに 7 行足された | 端末は設計どおり。移した直後の追記をターンに数えない |
| 実行ファイル | `query()` は同梱の `claude.exe`（381MB）を起動する。PATH の `claude` とは別 | 「決めてもらうこと」の 1 |

まだ確かめていないもの。

- 同じアカウントに 2 つの置き場所から別々にサインインしたとき、互いのログインが失効しないか（人間の操作が要る）。
- 別のアカウントでの `resume` が通るか。思考の署名が別の組織で通るか（`pnpm session-check --accounts` の項目）。上限に達したとき（`rejected`）の知らせの形。
- 端末の TUI の中の `/clear`・`/branch`・`/resume` で、引数で渡したフックの SessionStart が届くか。http 型のフックを引数で渡せるか。
- 初めてのディレクトリで端末に出る信頼の確認（今回は出なかった）。Mac の全部（node-pty、Keychain、プロセスの問い合わせ）。

## 決めたこと

| 点 | 決めたこと |
|---|---|
| Claude Code に触る実装の置き場所 | 新しいパッケージ `claude-link/` を作り、`server` が依存する。`@anthropic-ai/claude-agent-sdk` は `claude-link` にだけ許す |
| 契約の型の持ち主 | 型は `sdk` に置き、`server` と `claude-link` は `sdk` の型だけを読む |
| 動いている端末のセッションへの送信 | 出さない。操作したければ、終了してから引き取る |
| 持つセッションのプロセスの持ち主 | まずサーバーの中で持つ。`driver` の入出力の約束は、別プロセスの番人に差し替えられる形にしておく |
| 持つセッションが利用者の設定を読むか | 読む（user・project・local） |
| 見るだけのセッションのフック | 既定では何も足さない。任意の連携のプラグインは後で作る |
| clear の後の会話 | 同じ会話に連ね、履歴に区切りを入れる |
| アカウントの持ち方 | 置き場所を分け、起動のたびに選ぶ。durun-os はトークンに触れない |
| 上限に達したときの「別のアカウントで続ける」 | 人間の操作でだけ動かし、区分をまたぐときは確かめる |
| durun-os をほかの人に配るか | 配らない。自分の PC で自分のアカウントにだけ使う |
| 端末のプロセスの持ち主 | `server` が持ち、外のモジュールに `node-pty` を足す。持つセッションと同じ場所で、書き手の受け渡しを 1 か所で決める |
| 端末のプロセスへフックと MCP を渡すか | 起動の引数に JSON で渡す（`--settings`、`--mcp-config`）。環境には残らない |
| 身元を知るためだけの起動 | しない。そのアカウントで初めて会話を起動したついでに覚え、それまでは「分からない」と出す |
| 持つセッションと端末で使う実行ファイル | どちらも PATH の `claude`（`query()` に `pathToClaudeCodeExecutable` を渡す）。同じ会話ログに書くバージョンを 1 つにする。SDK とバージョンがずれたら、起動のたびに比べて診断に出す |

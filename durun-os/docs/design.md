# durun-os 設計

## 狙いと捨てるもの

| 狙い | 中身 |
|---|---|
| 作業場の構築 | アプリ内にブラウザを埋め込み、セッションと並べて置く。セッションが埋め込みブラウザを操作し、人間はその様子を見ながら対話する |
| OS との連携 | ネイティブ通知（アクション付き）、トレイ、グローバルショートカット、複数ウィンドウ |
| 速さと軽さ | 起動と画面の切り替えを速くする |

捨てるもの: Tailscale 経由のリモートクライアント。リモートが要るときは、スマホのネイティブアプリとして別に考える。

## 技術スタック

### 決め手はブラウザエンジン

要件の先頭は「埋め込みブラウザを外のセッションから CDP で操作する」こと。これはブラウザエンジンでほぼ決まる。

- Chromium を同梱するもの（Electron、Qt WebEngine、Electrobun の CEF モード）は、Windows でも macOS でも CDP が使える。
- OS の WebView を使うもの（React Native、WinUI / WPF、Flutter、Avalonia）は、Windows では WebView2 なので CDP が使える。macOS では WKWebView になり、CDP が使えない。

### 候補の比較

Tauri は除外した。Node サーバーは別プロセスのままでよい前提で比べる。

| 候補 | ブラウザの自動化 | ブラウザの上に UI を重ねる | いまの UI（Preact 約 2 万行） | 判断 |
|---|---|---|---|---|
| Electron | ◎ 両 OS で CDP | △ スクリーンショット差し替えで回避（VS Code が実績あり） | ◎ そのまま | 推奨（75%） |
| WPF / WinUI 3 + WebView2 | ○ Windows だけ | ○ WPF は `WebView2CompositionControl` で重ねられる。WinUI 3 は未確認 | ○ WebView2 に載せる | 次点（35%）。macOS を諦めるなら |
| Qt 6（QML + WebEngine） | ◎ 両 OS で CDP | ◎ QML の Popup を重ねられる見込み | ✕ QML で書き直し | 30%。書き直しを受け入れるなら |
| React Native（Windows / macOS） | △ Windows は環境変数で CDP を開ける見込み。macOS は不可 | ? 資料が見つからない | ✕ RN で書き直し | 15% |
| Electrobun（CEF） | △ CDP の API が未マージ | ? | ○ | まだ早い |
| Flutter / Compose / OS ごとのネイティブ | △〜✕ | Compose は重ねられない | ✕ 書き直し | 対象外 |

React Native を外した理由: macOS で CDP が使えず、WebView の上に View を重ねられるかを確かめる資料も無い。そのうえ UI を全部書き直すことになる。

OSS の部品を使えることも、Web の技術を選ぶ理由になる。ターミナル（xterm.js）、エディタ（CodeMirror 6、Monaco）など、品質の高い部品はどれも Web で書かれている。Qt や React Native を選ぶと、これらを使えない。

### サーバーとクライアントの分け方

同じ PC の中なら、プロセスを分けることによる遅さはほとんど無い。動いているダッシュボードで測ると、`/api/snapshot`（130KB）の往復は 3.5ms だった。その大半は JSON への変換と読み戻しで、同じプロセスの中で渡しても残る。Electron も画面とメインが別プロセスで、IPC でデータをコピーする。

- 同じプロセスにして効くのは、起動の速さと、サーバーの起動・終了の管理。
- 画面の速さを上げるには、SSE で毎回送っている全量のスナップショットを差分にする。長い一覧は仮想化する。

### メモリの内訳

モックで実測した（Windows、private bytes、ブラウザのタブ 2 枚）。

| プロセス | private |
|---|---|
| GPU（画面の合成） | 126MB |
| メイン（Node とウィンドウ管理） | 78MB |
| ペイン: ダッシュボード本体 | 62MB |
| アプリの UI | 33MB |
| ペイン: example.com | 25MB |
| 子ウィンドウ（重なり案 C） | 25MB |
| ネットワーク | 15MB |
| 合計 | 約 364MB |

固定でかかるのはメイン、GPU、ネットワークの約 220MB。あとはプロセス 1 つごとに 25MB 以上かかるので、規模が大きくなったときに効くのはプロセスの数になる。20 本のアプリを別々のプロセスに載せると、空に近くても 500〜660MB 増える。計測は `mocks/native-mock` の `pnpm metrics` でやり直せる。

### 先行事例

| 事例 | 学ぶこと |
|---|---|
| VS Code の統合ブラウザ（一般提供の時期は未確認） | 中身は WebContentsView。メニューやダイアログが重なるときはビューを隠し、スクリーンショットに差し替える。CDP は生で出さず、プロキシが複数のビューを 1 つのブラウザに見せる。チャットセッションごとに Playwright を 1 本つなぐ。人間が共有したページだけをエージェントに見せる。今回の要件に最も近い |
| OpenCode Desktop | Tauri から Electron へ移った。理由は WebKit の描画差、Windows でサーバーの別プロセスの起動が遅く失敗すること、サーバーを Electron の Node で動かしたかったこと |
| Claude デスクトップの browser pane | WebContentsView と言われている。裏に回ったペインの描画が止まる問題がある（`backgroundThrottling`） |
| Cursor の内蔵ブラウザ | エージェントに MCP ツールとして操作させる |

## 層の構成

見た目は XP、内部は現代の OS とアプリ基盤に倣う。手本の中心は VS Code で、Android、iOS、Fuchsia、Wayland から要点を採る。

```mermaid
flowchart TB
  subgraph apps["アプリ層"]
    direction LR
    M[マニフェスト] --- VM[モデル: 素の TS] --- V[ビュー] --- SV[サービス: サーバー側]
  end
  subgraph shell["シェル層: XP の見た目"]
    direction LR
    SH1[ウィンドウ枠] --- SH2[タスクバー] --- SH3[スタートメニュー] --- SH4[デスクトップ]
  end
  subgraph system["システム層: 素の TS"]
    direction LR
    SY1[起動と Intent] --- SY2[レイアウトと状態] --- SY3[コマンドとイベント] --- SY4[資源の貸し出し] --- SY5[認証の仲介]
  end
  subgraph host["ホスト層"]
    direction LR
    H1[web 実装] --- H2[electron 実装]
  end
  server[Node サーバー: 資源の持ち主]
  apps -- "AppContext だけを使う" --> system
  shell -- "状態を購読して描く" --> system
  system -- "Host の interface" --> host
  host -- "HTTP と SSE" --> server
  apps -. "サービスとして載る" .-> server
```

| 層 | 持つもの | フレームワーク |
|---|---|---|
| アプリ | マニフェスト、モデル（状態と操作）、ビュー。サーバー側で動かす部分はサービスとして分ける | ビューだけがフレームワークに依存 |
| シェル | ウィンドウ枠、タスクバー、スタートメニュー、デスクトップ、トースト。システム層の状態を購読して描くだけ | Preact |
| システム | アプリの登録と起動、Intent の解決、レイアウトの木、状態の保存と復元、コマンドと入力の割り当て、イベントの配信、資源の貸し出し、認証の仲介、capability の受け渡し | 素の TS |
| ホスト | 通知、クリップボード、保存、ブラウザペイン、ショートカット、トレイ、入力機器（MIDI・OSC）、秘密の保管庫、ローカルの資源の配信、サーバーとの通信。`web` と `electron` の 2 つの実装 | なし |
| サーバー | 資源の持ち主（セッション、PR、ファイル、機器）。アプリのサービスを載せ、外部のプロセスと機器をまとめて扱う | なし |

フレームワークを替えるときに書き直すのは、アプリのビューとシェル層だけにする。ホストの `web` 実装は、移行の足場とテストのために持つ（リモートのためではない）。

### どのプロセスで動くか

システム層の中身は、決める権限を持つ場所（権威）と、画面側の写しに分ける。セッションの MCP ツール、ワークフロー、機器からの操作はサーバーに届くので、決めるのはサーバーかメインに置く。画面（レンダラー）は購読して描くだけにし、秘密も置かない。

| もの | 権威を持つ場所 | 画面側 |
|---|---|---|
| コマンドの受付、イベントの配信、セッションへの送信の順番、認証の仲介、秘密 | サーバー | 結果を購読する |
| レイアウトの木、OS のウィンドウ、ブラウザペイン（WebContentsView）、CDP | Electron のメイン | 木の写しを購読して描く。変更はアクションとしてメインへ送る |
| アプリの状態、保存値 | アプリ（画面側）。保存はメインに頼む | — |
| 設定（スキン、窓の動き、アプリの項目） | Electron のメイン | 値の写しを購読して読む。書くときはメインに頼む（「設定とコントロールパネル」の節） |

経路は 2 つに絞る。画面とメインの間は Electron の IPC、メインと画面からサーバーへは HTTP（と SSE）。サーバーは Electron の `utilityProcess` に載せず、別のプロセスにする（2 つ目のモックで決めた）。アプリを閉じてもセッションを生かすなら、サーバーの寿命はトレイに持たせる。

### ローカルの守り

既成の仕組みを組み合わせ、暗号や認証の方式は作らない。

| 守るもの | 仕組み | 先例 |
|---|---|---|
| 画面とメインの間 | Electron の IPC。ポートを開かない | VS Code |
| サーバーの入口（`/api/host/*`、MCP） | `/api/host/*` は、起動ごとのトークンを本人だけが読めるファイルに置き、ヘッダーで照合する。durun-os が起動した会話の MCP は、会話ごとのトークンで照合する（「MCP のツール」の「呼び手の決め方」） | Jupyter のトークン、VS Code Server の `--connection-token` |
| 埋め込みブラウザの操作 | CDP のポートを開かない。メインが `webContents.debugger` で、貸したペインだけを MCP ツール越しに操作させる。使える CDP のメソッドは許可リストにし、クッキーや Storage を読むものは落とす | VS Code の統合ブラウザ |
| ペインから本体への侵入 | `will-navigate` で、ペインがダッシュボード自身のアドレスへ移るのを止める。シェルはダッシュボードのサーバーとは別のオリジン（`app://`）で配る | Electron のセキュリティの手引き |

HTTPS は使わない。HTTPS が防ぐのは通信の盗み見となりすましで、同じ PC のプロセスがポートに届くことは防げない。

### 先行事例から採るもの

| 事例 | 採るもの |
|---|---|
| VS Code | マニフェストで静的に宣言し、遅れて読み込む（contribution points、activation events）。層をまたぐ import を lint で禁じる。ホストの機能をサービスの interface にする |
| Android | 開く要求を Intent にして、システムがマニフェストと照らして開くアプリを決める。アプリはいつ閉じられても戻せるよう、保存する値をシステムに渡す |
| iOS（scene） | ウィンドウごとの状態を「開き直すための Intent と小さな状態」で持ち、システムが保存と復元をする |
| Fuchsia | アプリはマニフェストで宣言した capability だけを受け取り、グローバルな窓口を触らない。必須と任意を分ける |
| Wayland | アプリは中身だけを描き、位置・重なり・最小化はシステムが決める。閉じるのは要求で、アプリが「未保存がある」と答えられる |
| Windows のアプリモデル | 起動の理由（スタートメニュー、通知、Intent）を 1 つの入口に通す |
| Chrome 拡張の `activeTab` | 人間の操作をきっかけに一時的な権限を渡す。「このペインをセッションに渡す」に使う |
| TanStack Store、nanostores、Zag.js | 状態は `get` と `subscribe` だけを持つ素の TS に置き、Preact とは薄いフックでつなぐ。メニューやウィンドウの振る舞いを、見た目と分けて素の TS で書く |

採らないもの: プロセスの分離、IPC の IDL（FIDL、XPC）、実行時の権限ダイアログ、サンドボックス。アプリは全部自作で同じプロセスで動くので、capability は安全のためではなく、依存を見えるようにしてテストと引っ越しを楽にするために使う。TC39 の Signals は Stage 1 なので待たない。

### アプリの契約

```ts
// defineApp は const 型引数で宣言を受け、capabilities を文字列の配列に広げずに型へ写す。
// ビルドでマニフェストを JSON に抜き、起動時にスキーマで検証する（遅延読み込みとサーバー側での参照のため）。
export const manifest = defineApp({
  id: "pr-review",
  title: "PR レビュー",
  icon: "pr.png",
  launcher: { startMenu: true, desktop: true },
  window: { defaultSize: [900, 640], instance: "perTarget" },
  handles: [
    { action: "view", type: "pr" },
    { action: "view", type: "url", match: "https://github.com/*/pull/*" },
  ],
  capabilities: ["storage", "clipboard.write", "notify", "open"],
  optionalCapabilities: ["browserPane"],
  keepAlive: false,
  // どこで動かすか。ui は画面、service はサーバー側（VS Code の extensionKind に倣う）
  parts: {
    ui: "apps/pr-review/dist/ui.js",
    service: "apps/pr-review/dist/service.js",
  },
  // 外から呼べる操作。id は操作だけで、キー、MIDI、OSC、ワークフロー、セッションから「durun-os pr-review next-file」の形で呼ぶ
  commands: [
    { id: "next-file", title: "次のファイル", args: [] },
    { id: "approve", title: "承認", args: [], confirm: true },
    { id: "scroll", title: "スクロール", args: [{ name: "amount", type: "number", range: [-1, 1] }] },
  ],
  // ほかのアプリと交わすイベント
  events: { emits: ["pr.reviewSubmitted"], subscribes: ["session.branchChanged"] },
  // 借りる資源。セッションに書き込むアプリは、借りている間だけ書ける
  resources: [{ type: "session", access: "send", optional: true }],
  // 使う認証。値はアプリに渡さず、システムが要求に付けて送る
  auth: [{ provider: "github", scopes: ["repo"] }],
  // 保存値の版。形を変えたら上げ、migrate で古い版を読み替える
  stateVersion: 2,
});

// アプリの入口。Preact に縛らず、DOM の要素を受け取って描く。
type AppModule<S> = {
  mount(el: HTMLElement, ctx: AppContext<S>): {
    suspend(): S;
    dispose(): void;
    // マニフェストの commands の実装。起動していないアプリへのコマンドは、システムが起動してから渡す
    commands: Record<CommandId, (args: unknown, caller: Caller) => void | Promise<void>>;
  };
  migrate?(old: unknown, fromVersion: number): S;  // 合わなければ保存値を捨てて初期状態で開く
};

// 呼び手の種別。エージェントと機器からの confirm: true のコマンドは、必ず人間の確認を通す
type Caller = { kind: "human" | "device" | "agent" | "workflow"; id?: string };

type AppContext<S> = {
  intent: Intent;
  state: SavedState<S>;   // 版つき。読み込み時に stateVersion と照らす
  frame: FrameApi;   // 枠と、システムが描く UI に渡す値（「アプリの UI」の節）
  ui: UiApi;         // ダイアログ、通知、コンテキストメニュー
  onResize(fn: (w: number, h: number) => void): void;
  onVisible(fn: (visible: boolean) => void): void;
  host: HostFor<typeof manifest>;  // 必須の capability はそのまま、任意のものは | undefined で渡す
  open(intent: Intent): void;
};
```

`mount` の形にしたので、Preact のアプリは薄い包みで載り、xterm.js や CodeMirror も同じ形でそのまま包める。購読やタイマーは `ctx` から登録させ、`dispose` のときにシステムがまとめて解除する（Obsidian のプラグインと同じ）。

| capability | web 実装 | electron 実装 |
|---|---|---|
| `storage`（アプリごとに名前空間を分け、キーに版を持つ） | localStorage | ファイル |
| `clipboard.read` / `clipboard.write` | navigator.clipboard | clipboard |
| `notify`（押したときの Intent を持つ） | トースト | ネイティブ通知 |
| `open`（Intent を出す。外部ブラウザの指定も持つ） | window.open | shell.openExternal |
| `browserPane` | iframe か、無し | WebContentsView |
| `window.detach` | 無し | BrowserWindow |
| `shortcut.global` / `tray` | 無し | globalShortcut / Tray |
| `server`（型の付いた API と SSE の購読） | fetch + EventSource | 同じ |
| `settings`（設定の読み書きと購読。「設定とコントロールパネル」の節） | — | メインのファイルと IPC |
| `bindings`（割り当て表の読み書きと入力の取り込み。コントロールパネルが使う） | — | メインのファイルと IPC |
| `attention`（要対応の会話の一覧を受け、会話の葉を前に出す） | — | メインが数えて IPC で配る |
| `files`（この PC のフォルダの一覧と入口、ふつうのファイルの中身の読み、既定のアプリで開く。書かない） | — | メインが fs で読んで IPC で返す。中身は、文字が先頭 128 KiB まで、画像が 8 MiB まで。読める場所は限らない |
| `reviews`（会話が頼んだ差分のレビューを受けて、答える） | — | 頼みはサーバーが持ち、資源 `reviews` で配る。答えはメインが中継する |

### いまのダッシュボードのコードとの差

durun-os はダッシュボードのコードを持ち込まずに書き直すので、ここは書き直すときに避ける点の一覧として読む。

- 各アプリが `Float.tsx` を直接 import して自分の枠を描き、デスクトップアイコンも自分で出している。マニフェストと中身に分ける。
- localStorage が 23 ファイル、clipboard が 9 ファイル、location が 15 ファイルに散っている。capability に集める。
- `api.ts` が `toast` を import している。通信層はエラーをイベントとして出し、シェルが購読してトーストを出す。
- `hooks.ts` の BroadcastChannel と Web Locks は、ブラウザのタブ間で SSE を 1 本にするための仕組みで、ネイティブでは要らない。
- `server/access.ts` などの Tailscale まわりは外す。Host/Origin の検査は DNS リバインディング対策として残す。

### 新しく設計するもの

- **ブラウザペインと XP 風のウィンドウの重なり**。WebContentsView は DOM の上に描かれる。案は次の 3 つで、モックで手触りを比べる。
  1. 重なる間だけ、ペインをスクリーンショットに差し替える（VS Code の方式）
  2. 何もしない（比較用）
  3. メニューやダイアログを、透明な子ウィンドウに描いて上に重ねる
- **アプリ内のウィンドウと OS のウィンドウの行き来**。同じウィンドウの状態を、デスクトップの中の枠と、切り離した OS のウィンドウの両方で描く。
- **セッションも Intent を出す**。`present` などの「人間に見せる」要求を、人間の操作と同じ Intent に通す。人間がペインをセッションに渡す操作は、一時的な capability として扱う。
- **Intent の型の語彙**。`session` `pr` `jira` `url` `file` `text` など、このアプリの資源に合わせて決める。
- **移行の順序**。約 20 本を一度に移せないので、古い作りのアプリを包む互換のマニフェストを用意し、1 本ずつ移す。

## アプリの UI

アプリは AI が実装するので、品質にばらつきが出る。デザイン全体の一貫性を保つため、共通パーツで実現できることは共通パーツで作り、独自の UI で作り直さない。アプリならではの作り込みは独自の描画で自由に行う。UI は次の 3 段に分ける。

| 段 | 誰が描くか | アプリが書くもの | 例 |
|---|---|---|---|
| 1. 枠まわり | シェル | データだけ（マニフェストと `ctx.frame`） | タイトルバー、メニューバー、ツールバー、コンテキストメニュー、ステータスバー（フッター）、最小化したときの表示、タスクトレイ、ダイアログ、通知 |
| 2. 部品 | UI キット | 部品を組み合わせる | ボタン、入力、一覧、木、表、タブ、分割、空の状態、読み込み中、エラー |
| 3. 独自の描画 | アプリ | アプリならではの中身を自由に作り込む。色や余白はデザイントークンを使う | 差分の表示、グラフ、ゲーム、ターミナルやエディタの OSS |

### 先行事例

| 事例 | 採るもの |
|---|---|
| Win32、macOS の NSMenu | メニューはデータで、描くのは OS。タイトルバーもウィンドウマネージャーが描く（Wayland のサーバー側の枠） |
| SwiftUI の `.toolbar` `.commands` `.contextMenu` | アプリは置きたい操作を宣言し、置き場所と見た目はシステムが決める |
| VS Code の `menus` と StatusBarItem | メニューの項目はコマンドの id を並べ、`when` で出す場面を決める。ステータスバーは決まった形の項目だけを足せる。webview の中では `data-vscode-context` 属性で、右クリックのメニューの対象を宣言する |
| Raycast の拡張 | List、Detail、Form、ActionPanel など決まった部品だけで画面を組むので、誰が書いても同じ見た目になる |
| Windows のタスクバー | 最小化したウィンドウは、ボタンのバッジ、進捗、サムネイルで状態を伝える |
| Fluent UI、Primer | デザイントークン（色、余白、文字、角丸）と部品のライブラリを分けて持つ |

### 1. 枠まわり: データを渡すだけ

メニューとツールバーの項目は、`commands` に宣言したコマンドの id を並べる。キー、MIDI、OSC と同じコマンドなので、メニューから選んでも、機器から呼んでも同じ動きになる。

```ts
// マニフェストに足すもの
menus: {
  menubar: [
    { label: "ファイル", items: ["pr-review.refresh", "-", "pr-review.openInBrowser"] },
    { label: "表示", items: ["pr-review.toggleViewed"] },
  ],
  toolbar: ["prev-file", "next-file", "-", "approve"],
  // 右クリックした対象の種類ごとの項目。when で出す場面を絞る
  context: [
    { target: "file", items: ["pr-review.openInEditor", "pr-review.copyPath"] },
    { target: "comment", items: ["pr-review.reply", "pr-review.resolve"], when: "comment.unresolved" },
  ],
},
status: ["pr-review.ci", "pr-review.unresolvedCount"],  // ステータスバーの欄
minimized: { badge: true, progress: true, summary: true },
tray: { optional: true },

// 実行中にアプリが渡すもの
type FrameApi = {
  setTitle(t: string): void;
  setSubtitle(t: string): void;
  setBadge(n: number | null): void;
  setProgress(p: number | null): void;          // タスクバーとトレイにも出す
  setSummary(text: string): void;               // 最小化したときの 1 行
  setStatus(id: string, v: { text: string; tone?: Tone; command?: string }): void;
  setCommandState(id: string, s: { enabled?: boolean; checked?: boolean; label?: string }): void;
  setContext(key: string, value: unknown): void;  // when の条件に使う値
  onCloseRequest(fn: () => Promise<boolean>): void;  // 未保存の確認ダイアログを出せるよう Promise
};

type UiApi = {
  confirm(o: { title: string; body: string; danger?: boolean }): Promise<boolean>;
  prompt(o: { title: string; label: string; initial?: string }): Promise<string | null>;
  form<T>(o: { title: string; fields: FieldSpec[] }): Promise<T | null>;  // 決まった種類の入力欄だけ
  pick<T>(o: { title: string; items: PickItem<T>[] }): Promise<T | null>;
  notify(o: { title: string; body?: string; intent?: Intent }): void;
};
```

右クリックの対象は、DOM に属性で書く（VS Code の webview に倣う）。システムが右クリックを受け、`menus.context` から項目を選んで出す。

```html
<div data-context="file" data-context-args='{"path":"src/main.ts"}'>…</div>
```

### 2. 部品: UI キット

- まず Preact のコンポーネントとデザイントークンで作る。一覧・木・表の仮想化は既存の OSS を使う。部品の props は素のデータだけにし、Preact の型を表に出さない。こうしておけば、素の DOM のアプリで要る部品から順に Web Components へ包み直せる。初めから全部を Web Components と Shadow DOM で作ると、a11y・フォーカス・xterm.js などとの相性の手間が大きい（レビューの指摘）。
- 一覧、木、表は仮想化を組み込み、長いデータでも速さを保つ。
- 手早く作りたいアプリのために、Raycast に倣った「決まった画面」（List、Detail、Form）も用意する。データを渡すだけで作れ、将来のスマホアプリでも同じデータで描ける。使うかどうかはアプリが選ぶ。

### 3. 独自の描画とトークン

- 色、余白、文字、角丸、枠線はデザイントークン（CSS 変数）だけを使う。スキン（XP、ライト、ダーク）はトークンの値を替えて切り替える。
- アプリの CSS は Shadow DOM か名前空間で閉じ、ほかのアプリやシェルに漏らさない。

### スキン（XP と 98）

スキンは `<html data-skin="xp|98">` の 1 つの属性だけで切り替える（属性が無ければ XP）。切り替えの画面はこの属性を書き換える。部品は `ui/src/` にあり、`base.css` が骨組み（並び・大きさ・状態の出し分け）、`skins/xp.css` と `skins/98.css` が色と縁を持つ。シェルの枠・見出し・タブ・メニュー・タスクバーも同じ部品と class に載っている。見本は `apps/ui-gallery`。

先行事例から採ったもの:

| 事例 | 採るもの |
|---|---|
| 本物の画面写真（guidebookgallery.org の Windows XP Pro と Windows 98） | 色・寸法・縁の段数は、写真を 1 ピクセルずつ測った値にする。XP の見出しは 30px の縦のグラデーションを 1 行ずつ、横と下の縁は 3 段の青、タスクバーは 30px、ボタンは 23px で縁が `#003c74`。98 の見出しは 18px の横のグラデーション、縁は白・明るい灰・暗い灰・黒の 2 段 |
| XP.css（botoxparty/XP.css, MIT） | ボタンのマウスが乗ったとき・既定のボタンの縁の色、タブの橙の線、チェックボックスとラジオのグラデーション、プログレスバーの緑の塊 |
| 98.css（jdan/98.css, MIT） | 2 段の縁の組み合わせ（凸・凹・入力欄・窓）、見出しのボタンとチェック・ラジオ・スライダーのつまみの図形の座標、グループボックスの溝、スクロールバーの市松 |

新しく設計したもの:

- 骨組みとスキンを分け、スキンは `:where(:root[data-skin=…])` の中に CSS の入れ子で書く。`:where` で詳細度を揃えるので、スキンを足しても既存のスキンの規則とぶつからない。シェルやアプリが使う色はトークン（`--face` `--window` `--hilite` `--desktop` `--workspace` など）で渡す。
- 画像は写真を切り抜かず、CSS のグラデーションと SVG（data URL）で描き直す。XP の見出しのボタンは丸いグラデーションの角丸、98 の図形は 98.css の座標を `shape-rendering: crispEdges` のベクターの図形で描くので、拡大しても崩れない。XP の壁紙も空と丘のグラデーションで描く。
- 外へ落とす影は使わない。1 段の縁は `border`、2 段以上の縁（XP の窓の 3 段、98 の凸凹）だけを inset の `box-shadow` で描く。
- 部品の一覧: 窓（見出し、最小化・最大化・元に戻す・閉じる・ヘルプ・メニューのボタン、小さい見出し）、ボタン、チェックボックス、ラジオ、テキスト入力、テキストエリア、セレクト、スライダー、プログレスバー、タブ、グループボックス、リストボックス、ツリー、スクロールバー（全体に効かせる）、メニュー（メニューバー、ドロップダウン、区切り、チェック、ラジオ、子メニューの矢印、ショートカット）、ツールバー、ステータスバー、ダイアログ、ツールチップ、スタートボタン・タスクのボタン・トレイ・スタートメニュー。props は素のデータと関数だけにする。
- 中身の扱いを持つ部品: `MarkdownView`・`MarkdownSource`（「資料と会話の返答の描き方」）、`PermissionAsk` と `useSettled`（「許可の確認の見せ方と守り」）、見えない文字を見える形に替える `visibleText`（`ui/src/text.ts`）。
- sdk の入口は、全部を出す `@durun-os/sdk` と、型の `sessions`・`contexts`・`changes`・`reviews`、描画を伴わない関数の `permission`（許可の確認の要点と「許す」を押せるかの判定）・`text`（`visibleText`）。後の 2 つは、画面を読み込めないテストからも使えるように、部品の入口と分ける。

実装で決めたこと（スタートメニュー）:

- 部品 `StartMenu` は、XP の 2 列（左: 固定・最近・すべてのプログラム ▶、右: 場所と設定の段、上: 利用者の見出し、下: 終了の帯）を 1 つの DOM で持つ。98 は同じ DOM を CSS で 1 列に畳み、固定と最近を隠して「プログラム ▶」「設定」「終了」を並べる。
- 98 の縦の題字は `writing-mode: vertical-rl` と `text-orientation: sideways` を 180 度回して、本物と同じ下から上への向きにする（かなだけが直立のまま回って逆さになるのを避ける）。
- durun-os にある機能だけで段を作る。固定はブラウザ・セッション・メモ、最近は開いたアプリ（localStorage、固定は除く）、右はコントロール パネルとデスクトップの切り替え、下は「終了」（ホストの窓を閉じる）。ログオフに当たる機能は無いので出さない。

### AI が書いても崩れないようにする仕組み

- **lint で縛る**: 縛るのは、共通パーツと同じものを作り直すことだけにする。生の `<button>` `<input>` `<dialog>`、色や影の直書き（`#fff`、`box-shadow`）、`window.confirm`、`contextmenu` イベントの自前処理を禁じる。独自の描画（canvas、SVG、独自の部品の組み合わせ）は縛らない。lint の抑制は使わず、要る部品が無ければキットに足す。
- **キットに足す流れ**: 独自に作った部品が 2 つ目のアプリでも要るようになったら、キットへ移す。
- **雛形とスキル**: アプリの雛形と、キットの使い方を Claude Code のスキルにして、アプリを書くセッションに読ませる。
- **見た目のテスト**: アプリごとに決まった状態のスクリーンショットを撮り、前と比べる。キットの全部品を並べた見本のアプリも用意する。

### 新しく設計するもの

- マニフェストの `menus` `status` `minimized` `tray` と、`FrameApi` `UiApi` の形。
- 最小化したときの表示。XP のタスクバーのボタンに、バッジ、進捗、1 行の要約を出す。
- UI キットの部品の一覧と、どこまでをキットで受け持つかの線引き。

## アプリをまたぐ仕組み

どれも、アプリ同士が直接つながらず、システム層が仲立ちする形にそろえる。アプリはマニフェストで宣言し、システムが結ぶ。

### 設定とコントロールパネル

設定の項目はスキーマで宣言し、コントロールパネルはスキーマから画面を作る。項目を 1 つ足すのに、画面のコードは書かない。

分野は、システムの項目の「画面」「ウィンドウ」「マウス」「入力機器」「会話」「通知」「デバッグ」と、アプリが足す項目の分野に、項目ではなく一覧と操作の欄になる「割り当て」「アカウント」「認証情報」が加わる。「アカウント」は Claude のアカウントを足す・ログインする・外す分野で、決まりは `session-sdk.md` の「アカウント」。

```mermaid
flowchart LR
  sys["システムの項目<br>system/src/settings.ts"] --> col["collectSchemas<br>検証して集める"]
  man["アプリのマニフェストの settings"] --> col
  col --> main["メイン: settings.json<br>書く値を検証"]
  main -- "broadcast('settings')" --> r1["ホストの窓の画面"]
  main -- "broadcast('settings')" --> r2["外へ出した<br>窓の画面"]
  r1 --> cp["コントロール パネル<br>スキーマから部品"]
  r1 --> sh["シェル<br>data-skin<br>整列の追従、切り離し"]
  cp -- "set / reset" --> main
```

| 先行事例 | 採ったもの | 置き場所 |
|---|---|---|
| VS Code の設定（`contributes.configuration`） | 項目をマニフェストで宣言する（キー、型、既定値、名前、説明、選択肢）。設定の画面は宣言から作る。保存は JSON で、既定から変えた値だけを書く。宣言に無いキーはファイルに残し、読めないだけにする（アプリを外している間に値を失わない） | `sdk` の `SettingSchema`、`AppManifest.settings`、`hosts/electron/src/main/settings.ts` |
| GNOME の gsettings | スキーマに無いキーは読めない。型か範囲の合わない値は既定値として読む。書くときもスキーマで検証し、合わない値は捨てる | `system/src/settings.ts` の `valueOf`・`writeSetting` |
| Windows XP のコントロールパネル | カテゴリの表示（「作業する分野を選びます」→ 分野の中の項目）と、左の青い作業の欄。クラシック表示は全部の項目を 1 枚に並べる | `apps/control-panel/` |
| macOS のシステム設定 | 項目はシステムだけでなくアプリも足せ、アプリの項目はアプリの名前とアイコンの分野に入る | `categoriesOf` |

新しく設計したもの:

- キーは「範囲.名前」にし、アプリが足す項目は「アプリの id.」で始める。重なったキーと誤ったスキーマは、起動のときに落として理由をコンソールに出す。アプリがシステムの項目を横取りできない。
- 値の権威はメインに置き、木と同じく全部の窓の画面へ配る。スキーマを知っているのは画面なので、画面が起動のときにアプリの項目をメインへ知らせ（`settings:declare`）、メインはシステムの項目と合わせて書く値を検証する。知らされるまではシステムの項目だけを書ける。
- `hidden` の項目はコントロールパネルに出さない。アプリの画面で足し引きする値（エクスプローラーのお気に入り）を、全部の窓で共有して保存するのに使う。
- アプリは capability `settings` で読み書きと購読をする。購読の解除は葉を閉じるときにシステムがする。
- 保存の形は `{ version: 2, values }`。形を変えたら版を上げ、`migrateSettings` で読み替える。版 1 の `notes.newestFirst`（真偽）は `notes.order`（`newest` / `oldest`）に、`windows.tearOffRatio`（0.5）は `windows.tearOffThreshold`（50）に移す。
- 項目名は文にせず、機能の名前（名詞）にする。時間・回数・割合は値の側に `unit`（`分`、`回`、`%`）として出す（先例: iPhone の「自動ロック 1 分」）。説明は項目名に書かず `help` に書き、コントロールパネルの左の欄（XP の作業の欄）に、いま操作している（フォーカスのある、または押した・動かした）項目のものだけを出す。何も操作していないときは出さない。`SettingSchema` の `description` は使われていなかったので `help` に置き換えた。

最初の項目は `appearance.skin`（`xp` / `98`、`<html data-skin>` に当てる）、`windows.fitOnResize`（整列した窓の追従）、`windows.tearOffThreshold`（切り離しのしきい値、% の数）。アプリの項目の例は `notes.order`（並び順、enum）。

#### 実装で決めたこと（壁紙）

先行事例は durun-dashboard の壁紙（画像のファイルか URL で渡す、スキンの既定の絵に戻せる）と、Windows XP の「画面のプロパティ」（壁紙と表示 ◉ 中央 ○ 並べる ○ 拡大）。

- **項目**: `appearance.wallpaper`（新しい型 `image`。値は保存した画像の名前で、空なら「なし」＝スキンの既定の背景）と `appearance.wallpaperMode`（`center` / `tile` / `stretch`）。コントロールパネルは `image` 型を見本、`参照...`、`なし` で描く。
- **保存と配り方**: 画像はメインが預かる（設定の権威がメインなので）。画面が `settings:image` で種類と中身を渡すと、メインが `<userData>/workspace/images/<キー>/<時刻>.<拡張子>` に書き、名前を値にして全部の窓へ配る。種類は png・jpeg・webp・gif だけ（SVG は受けない）、上限は 32MB。値が指さない画像は消す。
- **URL**: 欄に入れた URL はメインが取って、ファイルと同じ置き場所に保存する（画面は外のサーバーへ触れず、オフラインでも残る）。https だけ、転送先も https、種類と 32MB はファイルと同じ。守れなければ取らず「取得できません」と出す（`hosts/electron/src/main/imageFetch.ts`）。
- **読ませ方**: 名前は「時刻.拡張子」の形だけを値に受け（`isImageName`）、`app://shell/images/<キー>/<名前>` で配る。選び直すたびに URL が変わるので、読み直しの工夫が要らない。
- **描画**: シェルが `--wallpaper` と `<html data-wallpaper>` を当て、`shell/src/style.css` がデスクトップ（`.area > .free`）の背景に敷く。外へ出した窓は枠が窓いっぱいに広がり背景が見えないので、壁紙は出ない。窓の中の作業領域は変えない。

### 周辺機器とネットワークからの操作（MIDI・OSC）

| 先行事例 | 採るもの |
|---|---|
| VS Code のコマンドとキー割り当て | 操作はすべて名前の付いたコマンドにし、キーの割り当ては「入力 → コマンドと引数」の表にする。`when` の条件で、どの場面で効くかを決める |
| Ableton Live の MIDI Map | 割り当てモードで画面の操作対象を選び、つまみを動かすと割り当たる（MIDI learn） |
| Stream Deck の SDK | 操作の種類をマニフェストで宣言する。機器のボタンにアプリの状態（点灯、表示）を返せる |
| Bitfocus Companion、TouchOSC | OSC と MIDI を、同じ割り当ての表で扱う |

新しく設計するもの:

- ホスト層の「入力機器」に、キーボード、グローバルショートカット、MIDI、OSC を並べる。どれも「入力 → コマンドと引数」の同じ表で割り当てる。OSC の受信はサーバー側、MIDI の入出力は画面側（Web MIDI）に置く（下の「MIDI と OSC の実装」）。
- つまみやフェーダーの値は、コマンドの引数の `range` に合わせて変換する。
- 機器へ返す出力（LED、表示）は、コマンドの状態としてアプリが返し、システムが機器へ送る。
- 割り当ての画面は、Ableton の MIDI learn に倣う。

#### 実装で決めたこと（`system/src/commands.ts`、`systemCommands.ts`）

書いていなかった細部は、VS Code に倣って次のように決めた。

- **コマンド**: `id`、`title`、`args`（`name`、`type`、`range`、`enum`、`optional`）、`confirm`。システムのコマンドは `edit.undo`、`desktop.next`、`window.close` のように `領域.動詞` で、アプリのコマンドはマニフェストの `commands` から `<アプリの id>.<id>` で登録する。メニューのコマンドは、引数をスカラー値だけにして、割り当て表からも呼べるようにする。Place のような木の入れ子の引数を持つ操作（開く、アプリを替える、浮かせる）は、いまは木のアクションを直接送る。
- **割り当て**: `{ input, command, args?, when?, valueArg? }`。`input` は `key`（`ctrl+alt+right` の書き方、修飾キーの順と大文字小文字は問わない）、`global`、`midi`（`cc` か `note`、番号、チャンネル）、`osc`（アドレス）。グローバルショートカットの登録は含めない。
- **解決**: 表の後ろから探し、後から足した割り当てが勝つ。`when` が偽の割り当ては飛ばして前を見る。コマンド名の前に `-` を付けた割り当ては、同じ入力の前の割り当てを外す（VS Code の keybindings と同じ）。未登録のコマンドは飛ばす。
- **`when`**: `!`、`&&`、`||`、括弧、`==`、`!=`、`<`、`<=`、`>`、`>=`。キーは `inputFocus`（入力欄にいる）、`outerWindow`（外へ出した窓）、`desktopCount`、`desktopIndex`。読めない式と未知のキーは偽にする。
- **range**: `valueArg` で指した引数の `range` へ、入力の値を線形に写し、範囲の外は端に寄せる（`scaleToRange`）。入力の範囲は MIDI が 0〜127、OSC が 0〜1。
- **既定の表と上書き**: `DEFAULT_BINDINGS`（いまのキーと同じ）を持ち、`setBindingOverrides` で上書きの表を渡すと、既定の後ろに足される。保存と編集は「割り当ての保存と編集」。
- **呼び手**: `run` が `false` を返すか引数が合わないとき、キーは効かなかったものとして OS やページへ返す。`confirm` のコマンドを MIDI か OSC から呼ぶときの確認は下の「MIDI と OSC の実装」。
- **アプリのコマンドの配送**: アプリは `mount` が返す `Mounted.commands`（宣言の `id` をキーにした関数の表）で、コマンドを実行する。システムのコマンド `<アプリの id>.<id>` は、そのアプリの**起きている葉**（`isLeafAwake`）へ届ける。休んでいる葉（hidden・suspended・failed）へは届けず、起こして呼ぶこともしない（キー 1 つで裏の窓が起き直すのを避ける）。
  - **どの葉か**: `frontLeaves(doc)` が、手前の葉から並べた葉の id を返す。free は重なり順の手前から（最大化があればそれだけ、最小化は除く）、tabs は選んでいるタブだけ、split と grid は並びの順。いまのデスクトップを先に、外へ出した窓を後ろに回す。先に当たる、そのアプリの起きている葉が受ける（VS Code の「フォーカスのあるエディタ」に当てる考え）。木に出ていない葉（別のデスクトップの `keepAlive`）は最後に回す。
  - **効かなかったとき**: 起きている葉がない、コマンドを持たない、関数が `false` を返す、関数が例外を投げる（その葉は `fail` で止める）のどれかなら `run` は `false` を返し、キーは OS やページへ返る。複数の葉へは配らない（受けた 1 枚で止める）。
  - **既定のキー**: 宣言の `key` は、`when: !inputFocus` の既定の割り当てとして、システムの既定の表と人の上書きの間に入る。人は上書きの表で替える（VS Code の `contributes.keybindings` と同じ並びに置く）。
  - 例: メモの `notes.focus-input`（新しいメモの入力欄へ移る、`ctrl+alt+n`）。
- **マウスの進む・戻る**: 入力 `mouse`（`back`・`forward`）を割り当て表に足し、既定で `nav.back`・`nav.forward` に割り当てる（`when` なし。入力欄にいても効かせる。Chrome・VS Code と同じ）。コマンドは、マウスの下の葉があればその葉だけ（`back`・`forward` を持たなければ何もしない）、無ければ手前の葉から数えて最初に持つ葉のアプリの `back`・`forward` を呼ぶ。受けるのはブラウザ（履歴）とコントロールパネル（`back` で分野からトップへ）。ボタンは、画面の `mouseup`（`button` 3・4）、Windows の `app-command`、ブラウザペイン（別の webContents）の `input-event` から入り、250ms 以内の同じボタンは 1 回にする。合成での確かめは `DURUN_OS_APPCMD`（README）。`sendInputEvent` は back・forward を送れない。

#### MIDI と OSC の実装（`system/src/midi.ts`、`midiProfiles.ts`、`server/src/osc.ts`、`shell/src/devices.ts`）

先行事例は、入力が Ableton の MIDI Map と Companion、出力（LED）が Stream Deck の SDK（コマンドが状態を返す）。次を新しく決めた。

- **MIDI の置き場所**: 画面側の Web MIDI（`navigator.requestMIDIAccess({ sysex: true })`）。依存は足さない。ロジックは system に素の TS で置き、`MidiAccessLike` を差し込む（テストは偽物）。本物は `shell/src/devices.ts` がつなぐ。メインの窓の画面だけが持ち、外へ出した窓は持たない。メインは `setPermissionRequestHandler` / `setPermissionCheckHandler` で `midi`・`midiSysex` を `app://shell` にだけ許す（ほかの許可は既定のまま）。設定 `devices.midi`（既定は無効）で開閉する。
- **入力**: note on（velocity 0 は off）・note off・CC を `InputEvent` にする。チャンネルは 1〜16。割り当ての `device` は、入力ポート名に含まれる文字（大文字小文字を問わない）で機器を絞る。抜き差しは `onstatechange` で追い、つながった入力から聞き始める。
- **離す動き**: 値を受ける割り当て（`valueArg`）だけが値 0 を通す。ほかの割り当ては値 0（ボタンを離した、note off、OSC の 0）では呼ばない。
- **出力（LED）**: コマンドの `state(args, ctx)` が `{ on, color?, effect? }` を返す（`color` は `red`・`green`・`blue`・`yellow`・`orange`・`white` か `#rrggbb`、`effect` は `blink`・`pulse`）。`ledWants` が、割り当て表の `midi` の入力ごとに、いま実際にその入力で呼ばれるコマンド（`when` と上書きを解決した後）の状態を引く。状態を持たないコマンドは消灯。送るのはポートごとに前回と違う分だけで、機器がつながったときは初期化してから全部を送り直す。木・設定・バスのメッセージが届いたら評価し直す（連続分は 1 回にまとめる）。閉じるときは機器を元のモードへ戻す。アプリのコマンドの状態は `mount` が返す `Mounted.states` で返し、変わったら `ctx.statesChanged()` で知らせる。
- **プロファイル**: `MidiProfile` は、機器のポートか（`device`）、使うポート（`port`）、つないだとき・閉じるときに送る列（`init`・`exit`）、状態を LED のバイト列にする `led` を持つ。プロファイルのある機器は、そのプロファイルが選ぶポートだけを使い、無い機器（DJ コントローラなど）は全部の入力を聞く（LED は出さない）。
- **Launchpad X のプロファイル**: 出典は Novation の「Launchpad X Programmer's reference manual」（p.6〜8、10、12〜15。頁はコードのコメントに書いた）。つなぐとプログラマーモード（`F0 00 20 29 02 0C 0E 01 F7`）へ入り、閉じると Live（`…0E 00 F7`）へ戻す。パッドはノート 11〜88（下の段が 11〜18）、上の段は CC 91〜98、右の列は CC 19〜89。点灯はチャンネル 1（静止）、2（点滅）、3（脈動）のノートか CC で、値がパレット番号（赤 5、橙 9、黄 13、緑 21、青 45、白 3。緑と橙は表の見た目から選んだ）。点滅は静止の色（消灯）との行き来にし、消灯は静止の色 0 を送る。RGB は LED の SysEx（`F0 00 20 29 02 0C 03 03 <番号> R G B F7`、各 0〜127）。使うポートは 2 つ目のインターフェースで、Windows は `MIDIIN2 (LPX MIDI)`・`MIDIOUT2 (LPX MIDI)`（名前が数字の無い `LPX MIDI` の 1 つ目は DAW 用なので使わない。名前の対応は Renoise の Duplex の表による）、Mac は `LPX MIDI In/Out`、Linux は `Launchpad X MIDI 2`。
- **既定の割り当て**: `DEFAULT_DEVICE_BINDINGS`。Launchpad X の下の段のパッド（ノート 11〜18）が `desktop.goto`（いまのデスクトップが緑、ほかは青）、上の段の CC 91〜94 が前・次のデスクトップと元に戻す・やり直す（白）。OSC は `/durun/desktop/next`、`/durun/desktop/previous`、`/durun/desktop`（値 0〜1 を 1〜9 に写して丸める）。ユーザーの割り当てはこの表の後ろに足す（次の「割り当ての保存と編集」）。
- **OSC**: サーバーが `node:dgram` の UDP で受ける。OSC 1.0 のメッセージとバンドル（入れ子も）、型は `i`・`f`・`s`・`T`・`F`。値は最初の引数（`T` は 1、`F` は 0、引数が無ければ 1）で、割り当て表の `osc` の入力に渡す（範囲は 0〜1）。ポートは設定 `devices.oscPort`（既定 0 = 無効）で、メインがサーバーへ `POST /api/host/osc` で知らせ、つなぎ直すたびに送り直す。待つのは既定でこの PC（`127.0.0.1`）だけ。設定 `devices.oscScope` を「LAN」にしたときだけ、スマホなど別の機器から受けるため全部のインターフェース（`0.0.0.0`）で待つ。認証は無いので、危ないコマンドは `confirm` で人間の確認を通す。受けた入力は bus の `{ kind: 'osc' }` で画面へ流し（保存しない）、メインの窓の画面だけが割り当て表を引く。コマンドの状態は、設定 `devices.oscReply`（送り先、既定は空で送らない）へ返す。割り当てた入力と同じアドレスへ 0〜1 の float で、変わった分だけを送る（TouchOSC に倣う）。送り先が `127.0.0.1` か `localhost` で受信ポートと同じときは、状態が入力として戻り続けるので送らない（`server/src/oscOut.ts`）。
- **外へ出した窓の葉**: 機器とつながるのはホストの窓の画面だけなので、そこに受ける葉が無いときは入力を外の窓へ回し、外の窓の葉の状態はメイン経由で受け取る（`hosts/electron/src/main/deviceLink.ts`）。
- **confirm と呼び手**: `dispatchDeviceInput` が、`confirm` のコマンドを人間以外（機器）が呼ぶとき、`AskConfirm`（シェルは ui の `Dialog`）で人間に確かめ、許されたら `caller.confirmed` を付けて走らせる。断られたら何もしない。確認が出ている間に来た呼び出しは断る（連打で積まない）。`confirmed` の無いエージェントなどは、これまでどおり `invokeCommand` が断る。キーは人間の操作なので確認しない。

#### 割り当ての保存と編集（`system/src/bindings.ts`、`learn.ts`、`apps/control-panel/src/bindings.tsx`）

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| 保存先 | 既定の表は書き換えず、ユーザーの分だけを `<userData>/workspace/bindings.json` に置く。読めない行だけを捨てる。既定を外すときは `-コマンド` の行を足す | VS Code の keybindings.json |
| 画面 | コントロールパネルの分野「割り当て」。設定のスキーマに乗せず、「認証情報」と同じ独立の欄にする。一覧に入力・条件・定義元を出し、同じ入力の割り当てを知らせる | VS Code のキーボード ショートカット |
| 外した既定 | 一覧に「削除済み」で残し、「元に戻す」で戻せる | — |
| 取り込み | 次に届いたキー・マウス・MIDI・OSC の入力を欄に入れる。「保存」を押すまで効かない。Esc でやめる | Ableton Live の MIDI Map |
| 文字の設定項目 | 打っている途中の値（ポート番号など）で動かないよう、Enter を押すか欄を離れたときに書く | — |

### 認証情報

| 先行事例 | 採るもの |
|---|---|
| VS Code の SecretStorage と AuthenticationProvider | 秘密は OS のキーチェーンに置く。拡張は「このプロバイダのこのスコープ」を求め、人間が許すと使える |
| Electron の `safeStorage` | OS のキーチェーンで暗号化して保存する |
| 1Password の `op run` | 秘密を使う側に見せず、実行の直前に環境変数として渡す |
| Chrome 拡張の `activeTab` | 人間の操作をきっかけに、一時的に権限を渡す |

新しく設計するもの:

- API キーなどの秘密は、アプリにもエージェントにも渡さない。サーバーにある「認証の仲介」が、要求の送り先に合わせてヘッダーに付ける。
- 認証の仲介を実装で決めたこと:
  - 保存はメイン（`hosts/electron/src/main/secrets.ts`）。値を `safeStorage` で暗号化して `<userData>/workspace/auth.json` に置く。送り先・ヘッダー名・許可の記録は平文。Linux の `basic_text` は鍵が無いので使えないものとして扱い、登録を断る。復号できなくなった行は仲介に渡さず、登録し直してもらう。
  - サーバー（`server/src/authBroker.ts`）は秘密をメモリにだけ置く。メインがつなぐたびに全量を `x-durun-token` つきの POST（`/api/host/auth/state`）で送り直し、ホストが切れたら捨てる。ディスクには書かない。
  - 許可はアプリ × プロバイダ × スコープ。アプリは sdk の `host.auth.request(provider, scope)` で求め、確認の OS ダイアログはメインが出す（画面からは偽れない）。許可済みなら尋ねない。秘密を消すと、そのプロバイダへの許可も消す。
  - 要求は `host.auth.fetch(provider, scope, req)`。サーバーが、許可の有無、送り先のオリジンの一致（登録は https のオリジンだけ）を確かめ、登録したヘッダーに秘密を付けて送る。アプリが渡した同名のヘッダーは秘密で上書きし、リダイレクトは辿らずそのまま返す（辿ると別のオリジンへ秘密を付けたまま送る）。
  - アプリを名乗るのは画面（システム層の `mountLeaf`）で、メインは IPC の送り元の窓までしか見分けられない。アプリ同士を隔てる強さは、ほかの capability と同じく「マニフェストの宣言」まで。エージェントには MCP の命令を出さない。
  - 登録と取り消しは capability `auth.manage`（コントロールパネルだけが宣言）。値は入力のときだけ画面を通り、一覧には出さない。ヘッダー欄を空にすると `Authorization: Bearer <値>`、書くと `<ヘッダー>: <値>`。
- ブラウザの認証は、人間がブラウザペインで一度ログインし、そのパーティションを作業場で使い回す。
- ブラウザのペインを貸すことは、そのサイトでの身元を貸すことになる。CDP で操作できれば、ページの中で人間と同じことができるからである。そのため次のようにする。
  - エージェントに貸すペインは、人間が普段使うパーティションと分けた、エージェント用のパーティションで開く。
  - 貸すのは人間の操作がきっかけで、期限と、操作してよいオリジンの範囲を持つ。範囲の外へ移ったら貸し出しを打ち切る。
  - CDP のメソッドは許可リストで絞る（「ローカルの守り」）。
  - 貸している間は、そのペインを休ませない（`keepAlive`、`backgroundThrottling: false`）。

### 会話の知らせと印

会話の返答が終わったとき、許可や質問の答えを待つとき、差分のレビューを頼んだとき、エラーで止まったとき、発言が届かなかったときに、OS の通知とタスクバーで知らせ、作業中・答え待ちを窓の外から分かる印にする。見張るのはホストのメインで、サーバーの資源 `conversations` をバスで受け、決め方は `system/src/attention.ts`（素の TS）が持つ。OS への出し方は `hosts/electron/src/main/attention.ts`、OS ごとの差は `badge.ts`。

| 先行事例 | 採るもの |
|---|---|
| Claude Code の Notification フックと端末のベル、Windows Terminal | 知らせの出どころは会話を動かしている側（durun-os ではサーバー）で、画面の部品ではない。端末が前に無ければタスクバーを点滅させる |
| Windows の FlashWindowEx（`FLASHW_TIMERNOFG`）、XP のタスクバー | 窓が前に出るまで点滅させ、点滅が止んだ後も見るまで色を残す。XP は橙、98 は反転の色 |
| Windows の重ねるアイコン（`ITaskbarList3::SetOverlayIcon`）と進捗（Windows Terminal の OSC 9;4） | 答え待ちは OS のタスクバーのアイコンに「!」を重ね、作業中は進捗を不定の表示にする。durun-os のタスクバーと見出しのアイコンにも同じ置き方で印を重ねる |
| macOS の Dock のバッジ、Badging API | 答え待ちと見ていない知らせの数をバッジに出す（Linux は `setBadgeCount`） |
| ブラウザの Notification（`onclick` で `clients.focus`） | 通知を押すと、その会話の葉のデスクトップへ移り、最小化を戻し、手前に出し、OS の窓を前に出す |
| Slack・VS Code の通知 | 人間がその会話を見ている間（葉が画面に出ていて、載せている OS の窓にフォーカスがある）は通知しない。条件は設定で「見ていないとき・いつも・出さない」から選ぶ |

新しく決めたこと:

- アプリが sdk の口で「注意を引く」を宣言する形にはしない。会話の葉は休んでいたり開いていなかったりするので、葉に見張らせると知らせが落ちる。葉と会話は Intent の `target`（会話の id）で結ぶ。会話の葉と見なすのは、会話のアプリで `target` がその会話の葉だけ（`system/src/tree.ts` の `showsConversation`）で、差分の葉は数えない。
- 知らせるのは、作業中から待機へ移ったとき（返答の終わり）、新しい確認待ちが出たとき、アカウントの身元の違いが届いたとき、届かなかった送信が増えたとき、エラーで止まったとき、レビューの頼みが来たとき。初めて見た会話と、続いている確認待ちと、初めの全量で受けた頼みでは知らせない。
- 1 つの会話に重なれば、答え待ち、送信失敗、エラー、レビュー、返答の順で 1 つを出す。身元の違いは答え待ちに数え、内容は「アカウントの確認待ち」にする。
- レビューを頼んだターンの終わりは、同じことを 2 度知らせないために OS の通知を出さず、印だけ付ける。
- レビューの通知と要対応の行は、会話の葉ではなく差分の葉へ飛ぶ。差分の葉が無ければ会話の葉の隣に開く。頼まれただけでは葉を開かない。
- 持つセッションは葉が無くても知らせ、押すと会話の葉を開く。見るだけのセッションは葉を開いているときだけ知らせる（端末が自分でベルを鳴らすため）。
- 見ていない知らせの印は、その会話を見たときか、次のターンが始まったときに外す。送信失敗の印は、次のターンが始まっても残り、送信を片付けると外れる。

#### 要対応（`apps/inbox`、`system/src/attention.ts`、`shell/src/attention.tsx`）

答え待ち、送信失敗、エラーで止まった、レビューを頼んだ、返答が終わった会話（エラーと返答は見ていないもの）を、コンテキストとデスクトップをまたいで 1 か所に並べる。先行事例は durun-dashboard の受信箱（種類の順、同じ種類では新しい順。ヘッダーの件数から一覧を開く）。

| 点 | 決めたこと |
|---|---|
| 数え方 | 印と通知と同じ `system/src/attention.ts` が決め、アプリは capability `attention` で受けて並べる |
| 数えない会話 | アーカイブとゴミ箱の会話、引き継いだ前の会話。印と通知からも外れる |
| 消える条件 | 答え待ちは、見ても残り、答えるか会話が止まると消える（身元の違いは、確かめるかアカウントを替えるまで残る）。送信失敗は、見ても、サーバーを起こし直しても残り、送り直すか消すと消える。レビューは、見ても残り、答えるか会話が取り消すと消える。エラーと返答は、見るか次のターンが始まると消える |
| 操作 | 行を押すと会話の葉へ飛ぶ（コンテキストを閉じていれば開き直す）。レビューの行は差分の葉へ飛ぶ |
| 行で答える | 許可の確認だけ、行の下の「許す」「断る」で答える。要点を取り出せるツールに限り、質問、MCP のツール、ExitPlanMode は会話へ飛んで答える（`apps/inbox/src/permission.ts`）。見せ方と守りは「許可の確認の見せ方と守り」 |
| 件数 | 通知領域の「作業中 n・要対応 n」。0 件でも置く。押すと要対応の葉を前に出し、無ければ開く |

通知領域に並ぶのは、要対応の件数、元に戻すとやり直す、サーバーの状態、起動と切り替えの時間、メモリとプロセスの数、使用量（聞けた値があるときだけ。`session-sdk.md` の「使用量」）、時計の順。

サーバーの状態は丸印だけにし、文はマウスを載せると出る。画面の幅が狭いときは、通知領域を次の順で隠す。要対応の件数と時計は残す。

起動と切り替えの時間、メモリとプロセスの数は、窓のボタン 1 つが 100px を保てないときにも隠す（`shell/src/metricsFit.ts`）。窓が増えると最初に隠れるのはこの 2 つになる。

| 画面の幅 | 隠すもの |
|---|---|
| 1100px 以下 | 起動と切り替えの時間、メモリとプロセスの数 |
| 800px 以下 | サーバーの状態 |
| 760px 以下 | 元に戻す、やり直す |
| 560px 以下 | 使用量 |

窓のボタンは同じ幅で 160px から 56px まで縮め、入らない分は次の段に回して、帯の中の上下の矢印で送る。手前の窓のボタンがある段までは自動で送り、手前の窓、並び、帯の幅のどれが変わっても送り直す（XP のタスクバー。記憶に基づく）。隠れた段に点滅しているボタンがあれば、その向きの矢印に色を付ける。

#### 許可の確認の見せ方と守り

要対応の行の下と会話の葉の許可の欄は、同じ部品 `PermissionAsk`（`ui/src/permission/`）を使う。先行事例は、出た直後のクリックを受け付けない、ブラウザの権限やダウンロードの確認（記憶に基づく）。

| 点 | 決めたこと |
|---|---|
| 要点 | 1 行で出し、収まらなければ省略する。広げると入力の全部を読める。取り出すのは、Bash・PowerShell のコマンド、Read・Write・Edit・MultiEdit・NotebookEdit のパス、WebFetch の URL、WebSearch の語、Glob・Grep のパターンとパス |
| 要点を取り出せないツール | 会話の葉では、入力の全部を 1 行で出す（要対応では答えない） |
| 見えない文字 | `visibleText` で替える。`\r` だけの改行と U+2028・U+2029 は改行の印（要点の行では ⏎）にし、制御文字、双方向の制御文字、幅の無い文字は `\u202E` の形で出す |
| 省略されている間 | 行を広げるまで「許す」を押せない |
| 書き込みの中身 | 書き換えるツールと、中身を持つ入力は、行に「中身 n 行」を出し、広げるまで「許す」を押せない |
| 並びが変わった直後 | 600ms は「許す」を押せない。会話の葉では、下の欄の並びが変わるたびに数え直す |
| 答え方 | 「許す」は既定のボタンにしない。答えを送っている間は、その行を押せない。答えは許すか断るかで、「常に許す」は無い |

### 資料と会話の返答の描き方

アプリ「資料」の本文（会話が `durun-os context open` で渡した Markdown）と、会話の葉の Claude の返答は、同じ部品 `MarkdownView` で整形して描く。読み手は素の TS で書き（`ui/src/markdown/` の `inline.ts`・`blocks.ts`）、Preact の要素に組むのは `view.tsx`。アプリが依存できるのは sdk と preact だけなので、外のライブラリは使わない。

| 点 | 決めたこと |
|---|---|
| 切り替え | 「整形」「原文」。資料の葉は見出しの右、会話の葉は道具の列の「»」のメニューの終わりに置く。葉ごとに保存し、初めは整形 |
| 会話で整形するもの | Claude の返答だけ。人間の発言、ツールの呼び出しと結果、考えた内容は文字のまま |
| 書き途中の返答 | 整形する。閉じていない囲みはコードとして出し、書きかけの区切りの行は表とみなす。書き足しのたびに読み直すのは、変わりうる終わりの塊だけ |
| 会話の中の見出し | 1 段目は本文の 1.2 倍、2 段目は 1.1 倍、以下は本文と同じ |

整形には限りがある。返答は 1 つごとに数え、履歴全体の合計には限りが無い（`ui/src/markdown/limits.ts`）。

| 限り | 超えたとき |
|---|---|
| 本文 20 万字、要素 2 万 | 本文の全部を原文で出し、訳を添える |
| 表の足りない所を埋めるセル 5,000（cmark-gfm の `MAX_AUTOCOMPLETED_CELLS` と同じ考え） | その表を文字のまま出す |
| 引用と箇条書きの入れ子 20 段、強調の印の重なり 20 段 | 超えた分を文字のまま出す |
| 描画の例外 | 本文の全部を原文で出し、訳を添える |

本文は会話が書いた信頼できない内容として扱う。

| 点 | 決めたこと |
|---|---|
| HTML | HTML の文字列を作らず、`innerHTML` も使わない。生の HTML は文字のまま出す |
| 読む書き方 | `#` の見出し、段落と改行、箇条書き（入れ子、作業の印）、表、コード（囲みと字下げ）、引用、水平線、行内の太字・斜体・取り消し線・コード・リンク |
| 読まない書き方 | 参照リンク、下線の見出し、脚注、文字参照。文字のまま出す |
| 強調 | `*` と `~~` は前後の空白だけを見る（`**「重要」**です` も太字にする） |
| リンク | http と https の絶対 URL だけ。相対パス、`file:`、`javascript:` は文字のまま。押すと隣のブラウザの葉で開く。文が URL かドメインに見えて行き先のホストと違えば、行き先のホストを添える。文の見えない文字は `visibleText` で替える |
| 画像と mermaid | 画像は読み込まずリンクにする。mermaid はコードとして出す |

先行事例は durun-dashboard の `Markdown.tsx`（HTML にしない、画像はリンク、日本語の文に続く URL の切り方）。CommonMark と GFM の決まりは、仕様書を開かず記憶に基づく。

### 会話の葉の欄の並べ方

会話の葉は、上から見出し、道具の列、履歴、下の欄の枠、送信欄を並べる。見出しのアカウントの表示を押すと、見出しの下にアカウントを替える欄が開く（`session-sdk.md` の「アカウント」）。

| 点 | 決めたこと |
|---|---|
| 枠の中の順 | 許可の確認と質問、アカウントの確認、届かなかった送信、待たせている送信 |
| 高さ | 枠は葉の半分までを使い、超えた分は枠の中で流す。履歴は 8em 以上を残す |
| 畳む | 届かなかった送信と待たせている送信は、見出しを押すと畳める。会話を選び直すと開く |
| 長い理由 | 届かなかった送信の理由は 2 行で省略し、全文はマウスを載せると出る |

### アプリの横断とセッションの交通整理

| 先行事例 | 採るもの |
|---|---|
| Android の Intent と AudioFocus | 開く要求は Intent でシステムが解決する。1 つしか使えない資源（音声の出力）は、システムが貸し出し、取り上げるときは前の持ち主に知らせる |
| Kubernetes の Lease | 期限付きで借り、更新しなければ手放したとみなす |
| VS Code の contribution points | 「このイベントを受ける」「このコマンドを出す」をマニフェストで宣言する |

新しく設計するもの:

- **イベント**: アプリは `events.emits` と `events.subscribes` を宣言し、サーバーが配る。イベントは「資源が変わった」という通知に限り、中身は受けたアプリが読み直す。出来事を保存して配り直す仕組みは作らない。休んでいる（suspended の）アプリには配らず、戻ったときに読み直させる。セッションと PR の連携は、`session.branchChanged` を PR レビューが受ける形で書く。
- **差分の配信**: 資源ごとに増え続ける版番号（`rev`）を持たせる。差分は「どの資源の、どの版からどの版へ」の形で送り、版が飛んだら全量を取り直す。再接続したときも、手元の版を送って続きを受け取る。
- **ワークフロー**: ワークフローも Intent とコマンドを出すだけの利用者として扱う。アプリを起動したいときは Intent を出す。
- **セッションの交通整理**: まずは、セッションごとの送信の順番待ち（FIFO）と、送り手の印、人間の入力の優先だけで作る。いまのセッションごとの送信・受信の許可の延長で足りる見込みがある。足りなくなったら、サーバーが期限付きで貸し出す仕組み（Lease）に進める。そのときは、古い持ち主の書き込みを弾く番号（フェンシングトークン）を付け、更新はサーバー側で持つ（裏に回った画面はタイマーが間引かれるため）。

#### イベントと差分の配信の細部

実装で決めた点。先行事例は、VS Code の `activationEvents` と contribution points（宣言で受け手を決める）、Kubernetes の watch の `resourceVersion`（版つきの差分で続きを渡し、足りなければ全量を取り直す）、Server-Sent Events の `Last-Event-ID`（再接続で続きを求める）。

| 決めたこと | 内容 |
|---|---|
| 経路 | サーバー → ホスト（SSE `/api/host/bus`）→ 画面（IPC）。画面はトークンを持たないので、HTTP はホストが話す。ホストは今の `/api/host/*` と同じトークンで守る |
| 宣言の渡し方 | 画面が全アプリの `events` をホストへ送り、ホストがサーバーへ POST する。サーバーは起き直すと忘れるので、ホストが接続のたびに送り直す |
| 発行 | アプリは `ctx.events.emit(name, resource?)`。宣言に無い名前は、画面の側で投げ、サーバーも 403 で弾く。画面から送り手に `os` を名乗れない |
| 受け手 | サーバーが `subscribes` の宣言と照らして受け手の id（`to`）を決める。出した本人には返さない。通知を受けて自分の資源を更新し直すと、更新が回り続けるため |
| 休んでいるアプリ | `createBus().setDeliverable(appId => boolean)` が配るかを決める口。既定は全員に配る。休ませる仕組みがここにつなぐ |
| 資源の版 | 資源ごとに `rev`（0 から 1 ずつ）。差分は `{resource, from, to, patch}`。サーバーは直近 64 件だけ持つ |
| 画面の追従 | `from` が手元の版と一致するときだけ差分を渡す。古い差分は捨て、飛んだら全量を `GET /api/host/resources/<資源>` で取り直す。全量を待つ間の差分は、全量より新しいものだけ続けて当てる |
| 再接続 | ホストが画面へ渡した最後の版を `?since={epoch, revs}` で送る。履歴に続きがあれば差分を、無ければ `reset` を返す |
| サーバーの起き直し | 起動ごとの `epoch` を `hello` で流す。変わったら、版が同じ数でも手元の版を捨てて取り直す |
| 資源の例 | `sessions`（動いているセッション一覧）。差分は `{upsert, remove}`。変わるとイベント `session.changed` も流す |
| 休んでいる間の取りこぼし | イベントは保存しない。戻ったアプリが `resources.read` で読み直す（休ませる仕組みの側で呼ぶ） |

### クライアントとサーバーの役割分担

| 先行事例 | 採るもの |
|---|---|
| VS Code Remote の `extensionKind` | 拡張を、画面の側（ui）とファイルのある側（workspace）のどちらで動かすかを宣言する。同じ PC なら両方が同じ場所に来る |
| VS Code の `asWebviewUri`、ファイルシステムプロバイダ | 資源を URI で名指しし、読み方はシステムが決める |
| Plan 9 の名前空間 | 資源の居場所を、名前の付け方で隠す |

新しく設計するもの:

- アプリの部分は `parts.ui` と `parts.service` に分けて宣言する。機器、外部のプロセス、重い読み書きは service に置く。ui から service への呼び出しは、ほかと同じく HTTP にする（経路を増やさない）。
- 大きなファイル（動画など）は、サーバーが HTTP の Range 要求に応えて配れば、画面がそのままストリームで再生できる。資源を URI で名指しする仕組みは、スマホのアプリを作るときに決める。

## 作業場の構成

人間が作業場を自由に組めるよう、レイアウトを木にする。葉がアプリ、枝が並べ方で、枝の中に枝を入れられる。XP のデスクトップも、自由配置の枝として同じ木に入れる。

```mermaid
flowchart TB
  root["free: XP のデスクトップ"]
  root --> w1["frame: ウィンドウ枠"]
  root --> w2["frame: ウィンドウ枠"]
  w1 --> split["split 60 : 40"]
  split --> tabs["tabs"]
  split --> stack["stack"]
  tabs --> a1(["セッションのチャット"])
  tabs --> a2(["PR レビュー"])
  stack --> a3(["ターミナル"])
  stack --> a4(["ブラウザペイン"])
  w2 --> grid["grid 2 x 1"]
  grid --> a5(["使用量"])
  grid --> a6(["タスク"])
```

```ts
// 保存する木。葉の active / hidden / suspended は実行時の状態なので、ここには入れない。
type LayoutNode =
  | { id: string; kind: "leaf"; app: AppId; intent: Intent }
  | { id: string; kind: "container"; layout: string; props: unknown; children: string[] };
// デスクトップごとに根を持ち、OS のウィンドウはどのデスクトップを出すかを持つ。
// 読み込み時に、親が 1 つ、循環なし、宙に浮いた id なしを検証する。
type LayoutDoc = {
  version: 2;
  windows: { bounds: Rect; workspace: string; display?: string }[];
  workspaces: { id: string; name: string; rootId: string }[];
  nodes: Record<string, LayoutNode>;
};

// 並べ方はアプリと同じく登録して足す。
type ContainerKind<P> = {
  kind: string;
  render(node: LayoutNode, slots: HTMLElement[]): void;
  dropZones(node: LayoutNode, rects: DOMRect[]): DropZone[];
  insert(props: P, child: string, zone: DropZone): P;
  remove(props: P, child: string): P | "collapse";
};
```

| 先行事例 | 採るもの |
|---|---|
| i3 / sway | 葉がウィンドウ、枝がコンテナの n 分木。split・tabs・stack は枝の属性で、子を保ったまま並べ方だけを切り替えられる |
| Wave Terminal、FlexLayout | 木の変更はすべてアクション（移動、入れ替え、挿入、削除、大きさの変更）に通す。保存、undo、セッションからの操作を同じ入口にできる。ドロップ先は辺と中央 |
| Lumino（JupyterLab）、tldraw | 並べ方（Layout、ShapeUtil）を登録して足せる。ほかの事例は種類が固定 |
| Dockview、`moveBefore()` | 木を組み替えても葉の DOM を作り直さない。Chrome 133 の `moveBefore()` は状態を保ったまま要素を移せる |
| Blender | 枠と中身の種類を独立させる |

新しく設計するもの: 子の置き方（比率、矩形、重なり順）を親の `props` に持たせ、ノードの型を変えずに並べ方の種類を足せるようにする。

決めたこと:

- 自由配置（XP のデスクトップ）も木の中の枝にする。「枠の中にグリッド、その中にタブ」も「タブの中に自由配置」も、同じ仕組みで表す。
- 並べ方そのものも、アプリと同じく後から足したり拡張したりできるようにする。口（`ContainerKind` の interface）は初めから決めておく。最初は free・split・tabs・grid を内蔵で作り、マニフェストで登録してビルドし直す仕組みは、5 つ目の並べ方が欲しくなったときに作る。
- ブラウザペインは DOM の上に描かれるので、`free` の枝でウィンドウが重なると隠れる。覆われている間だけスクリーンショットに替える（VS Code の方式）。覆われているかは、ペインの置き場所の 9 点を `elementFromPoint` で当てて決めるので、並べ方の種類やメニュー、ダイアログによらず同じ判定で済む。替えている間のビューは隠さず窓の外へ出す。隠すと描画と入力の処理が止まり、貸したペインをエージェントが操作できない（2 つ目のモックで確かめた）。
- ペインの画像の撮り方（先例: Playwright は `Page.captureScreenshot` で、画面に出ていない描画面から撮る）。Electron の `webContents.capturePage` は窓の描画面を読むので、窓の外へ出したペインや最小化した窓では「Current display surface not available」で失敗する。そこで、エージェントの screenshot も、画像に替えている間の画像の撮り直しも、CDP の `Page.captureScreenshot` で撮る（許可リストに足したのはこの 1 つ）。窓の外へ出したペインでは scroll は効いていて、撮れなかっただけだった（`pnpm sandbox` と同じ流れで、ページの scrollY が 400 になることで確かめた）。最小化した窓の中のペインは Chromium が描画を止めるので、`CDP` でも返らない。最小化している間は、窓の外の座標に置いた、中身の無い窓（タスクバーにも出ない）へペインを預け、戻したら載せ替える。画像に替えている間は、読み込みが終わったとき・エージェントの操作が終わったときに撮り直して画面へ送る。
- 埋め込むエディタの既定は CodeMirror 6 にする。

### 組み替えの手触り（3 つ目のモック、人間が触って決める）

| 先行事例 | 採ったもの | 置き場所 |
|---|---|---|
| Windows・macOS・GNOME の仮想デスクトップ | デスクトップごとに木の根を 1 つ持つ。替えても、ほかのデスクトップの葉は生かしたまま。Ctrl+Alt+←→ と Ctrl+Alt+数字で替える（Win キーは OS が取る） | `LayoutDoc.workspaces`、タスクバーのデスクトップのボタン |
| VS Code、Dockview、FlexLayout | 見出しやタブを掴んで、葉の 4 辺と真ん中へ置く。タブの列へ置くとタブに入る | `shell/src/drag.ts` |
| 並べ替えできる一覧（SortableJS など） | 掴んでいる間から、離したときと同じ配置を描く。影や枠の印は出さない（人間が決めた）。画面側で同じ `reduce` を当てた木を描き、離したらメインへ同じアクションを送る。組み込まれた自分の上では今の配置を保ち、行き来でちらつかないようにする | `dragLive`、`setPreview` |
| i3 / sway | 子を保ったまま並べ方を替える（左右・上下・タブ・グリッド・自由配置）。子が 1 つになった split・tabs・grid は畳む | `relayout` アクション、`system/src/tree.ts` の `tidy` |
| Windows のスナップ、FancyZones | 何もない背景の端（32px と、画面の外へ行き過ぎた所）で半分に寄る。ほかの窓の上は、ピラミッドを上から見た形の 9 領域（外側の帯は別の窓として並べる、内側の帯は同じ窓のペインにする、中央はタブとして重ねる）。行き先は掴んでいる窓が無いとしたときの配置で決め、マウスが乗っている窓を行き先の種類ごとに塗り分け、乗っている領域を濃く塗る（人間が決めた） | `shell/src/regions.ts` |
| XP | 枠の最小化・最大化（見出しのダブルクリック）、タスクバーのボタンで手前に出す・最小化、デスクトップの右クリックの「重ねて表示」 | `Frame.tsx`、`Taskbar.tsx` |
| i3 / sway、PaperWM | 自由配置でも、辺を共有する枠どうしはタイルと同じく振る舞う。縁を掴むと、同じ線にある枠の辺が全部一緒に動く。辺を共有しない枠は、その枠だけが変わる（フロート型）。右クリックの「整列」で、今の配置にいちばん近いグリッド（行や列ごとに数が違ってよい）へ並べる。同じ側に並ぶ隣の枠は、境目の近くを掴んだときだけ一緒に動く。ほかの枠が整列していて空きが 1 つなら、掴んでいる枠はまだ整列の一員とみなし、空きは仮想の「空き」の葉があるタイルとして扱い、真ん中ではまり、辺へ寄せるとその側の半分に寄る（人間が決めた） | `system/src/arrange.ts` |
| Blender | 枠と中身の種類を分ける。葉の見出しのアイコンからアプリを替える。中身の無い葉（空き）はアプリの選び手を出す | `EMPTY_APP`、`Leaf.tsx` |
| Dockview、`moveBefore()` | 葉の DOM とアプリは置き場で持ち続け、描く場所が変わったら要素を移す。iframe も読み直さない | `system/src/apps.ts` の `showLeaf` |
| FlexLayout、Wave Terminal | 木の変更は全部アクションに通すので、undo・redo はメインで木を積むだけで済む | `hosts/electron/src/main/main.ts` の `apply` |
| Windows のスナップ | 画面の解像度が変わっても、スナップした窓は同じ割合のまま。整列した枠（辺の 3 本以上が端かほかの枠の辺に付いている）を、ホストの窓の大きさに合わせて伸ばす。辺の座標ごとに同じ式で伸ばすので、共有した辺は共有したまま | `fit` アクション、`arrange.ts` の `fitRects` |
| Chrome のタブの引き抜き、Dockview のポップアウト | 窓がホストの窓の外へ大きくはみ出したら、その場で OS の窓にし、離すまでポインタに付いて動かす。ホストの窓へ戻すと元に戻る | `drag.ts` の `tearOff` |
| VS Code のエディタを別の窓へ出す、Electron の見出しの無い窓 | 外へ出した窓は見出しの無い OS の窓に XP 風の見出しを描く。動かすのは自前のドラッグで `setBounds` を当てる（`-webkit-app-region: drag` では、離した場所での組み込みとダブルクリックが取れない） | `hosts/electron/src/main/outer.ts`、`Frame.tsx` |

新しく設計したもの:

- 並べ方ごとの子の置き方（比率、矩形、選んだタブ、列の数）の出し入れを `system/src/containers.ts` に閉じ込め、木の組み替え（外す・置く・包む・畳む）は並べ方の種類を知らずに書いた。5 つ目の並べ方は、ここに 1 つ足せば組み替えがそのまま効く。
- 並べ方を替えたとき、前の並べ方の props を `memo` に残す。自由配置からタブにして戻すと、矩形が戻る。
- デスクトップの根は自由配置に限る（人間が決めた。タイル型は持たない）。根が自由配置でない前の版の保存は、最大化した枠 1 つに包んで読む。
- 枠の見出しはデスクトップの中に残るよう寄せる。下や右へ出しすぎると掴めなくなるため。
- ブラウザペインの覆いの判定は、ペインの 9 点に加え、枠やメニュー（`data-overlay`）と交わる部分の 9 点も当てる。端を少し覆う枠を見落とすと、ペインが枠の上に描かれる。
- undo で前の木に戻すとき、残っている葉の Intent（ペインの URL）と、今見ているデスクトップは今のものを使う。ペインが前の URL へ戻らないようにするため。見るだけの操作（手前に出す、タブを選ぶ、デスクトップを替える）は undo に積まない。
- 閉じた葉の保存値は起動のときまで捨てない。undo で戻した葉が前の中身で開く。
- 外へ出した窓は `LayoutDoc.outer` に持つ。根は中の窓を 1 つだけ最大化した自由配置で、中の窓の見出しが OS の窓の見出しを兼ねる。デスクトップと同じ形の根にしたので、葉の並べ替え、ペインの判定、undo はそのまま効く。中身が無くなった外の窓は `reduce` の後で閉じる。
- 外へ出した窓は 1 組のタイルなので、別の窓として並べる帯を持たない。辺から 30% まではペイン、内側はタブ。外の窓どうしの当たり判定はメインが窓の位置で行い、行き先を相手の画面へ知らせて塗らせる。
- 外の窓をホストへ戻す（Chrome・VS Code・Visual Studio のタブを元の窓へ戻すのに倣う）。見出しのドラッグはメインが OS の窓を動かしているので、ポインタがホストの窓の中に入ったら、メインが位置をホストの画面へ中継する。ホストの画面は、ホストの中で掴んだときと同じ 9 領域と色分けで行き先を決め、離したときと同じ配置を描き、離したらそのアクションを送る。外の窓の 1 組のタイルを丸ごと動かすので、中に入れたペインやタブもまとめて戻る。
- 副ボタン（既定は右）の見出しのドラッグは「そのまま動かす」なので、ほかの外の窓への組み込みも、ホストの窓への中継もしない。ホストへ戻すのは主ボタンのドラッグと右クリックのメニューだけにする。
- 戻す行き先を描く間、外の窓は透明に近くする（Chrome がタブの列へ戻すときに掴んだ窓を消すのと同じ）。0 にせず、ポインタを受け続けさせる。外の窓どうしの判定が先で、ほかの外の窓の上ならホストより優先する。
- 右クリックの「元の窓に戻す」（VS Code の「メイン ウィンドウに移動」）は `outer/rejoin` で、今のデスクトップに、外の窓が今ある位置をホストの窓から見た座標で浮かべる。見出しがデスクトップの中に残るよう寄せる。
- ホストの窓の上へ外の窓を重ねて置くことはできない（上で離すと戻る）。
- 窓ごとにシェルの画面が 1 つあり、自分が描く根の下の葉だけを生かす。葉の保存値はメインがほかの画面へ配り、窓を移った葉が今の中身で開く。ブラウザペインは置いてほしいと言ってきた画面の窓へ載せ替え、手放した画面からの「隠して」は聞かない。

## アプリ単位のビルドと差し替え

- `apps/<id>/` を 1 つのパッケージにする（「ディレクトリの構成」の節）。普段は esbuild で 1 つにまとめ、アプリごとの ESM のビルドは開発のときだけ作る（下の「実装で決めたこと」）。
- `preact` とシステムの API はビルドに含めず、import map で 1 つのコピーを指す（JupyterLab の `singleton` と同じ考え）。20 本が同じリポジトリにあるので、Module Federation は使わない。
- 動かしながらの差し替えは、開発のときだけの機能にする。ESM は一度読み込んだモジュールを捨てられないので、差し替えるたびに古い版がメモリに残る。開発中はこれを許し、溜まったら画面のプロセスを作り直す。普段使いの更新は、再起動してレイアウトの木と保存値から戻す。
- 差し替えは、システム層が次の順で行う。状態をシステムに置いて作り直す方式（VS Code の webview、Obsidian）。import map には `preact` のほか、`preact/hooks` と `preact/jsx-runtime` も入れる。

```mermaid
sequenceDiagram
  participant B as アプリのビルド
  participant S as システム層
  participant O as 古い版
  participant N as 新しい版
  B->>S: pr-review が変わった
  S->>O: suspend
  O-->>S: 保存値
  S->>O: dispose
  S->>N: 新しい版を import して mount
  Note over S: レイアウトの木と葉の id は変えず、保存値を ctx.state で渡す
```

### アプリの差し替え（実装で決めたこと）

先行事例は VS Code の webview の再読み込み（状態を保存して作り直す）と Vite の HMR（import map と見張りで差し替える）。新しく決めたのは次の点。

| 項目 | 決めたこと |
|---|---|
| 有効にする条件 | 環境変数 `DURUN_OS_DEV=1`。普段の `pnpm start` は今までどおり 1 つに束ねた版で動く |
| ビルド | `hosts/electron/appBuild.ts`。`apps/<ディレクトリ名>/` ごとに esbuild の ESM を `dist/apps/<名>/index.js`（CSS は `index.css`）に出し、`scripts/dev.mjs` が見張る。ビルドが通るたびに `built.json`（版と CSS の有無）を書く。失敗した版は書かず、動いている版を残す |
| シングルトン | import map は `preact`、`preact/hooks`、`preact/jsx-runtime` に加えて `@durun-os/sdk` を `dist/vendor/*.js` の 1 つのコピーへ向ける。sdk も外すのは、部品（`ui`）が各アプリに複製されるのを避けるため。画面側（シェル）は束ねた版の preact を使うので、preact は画面とアプリで別のコピーになる。アプリの中の描画はアプリ側の 1 つのコピーで閉じる |
| index.html | 開発のときだけ、メインがその場で import map を差し込み、CSP にそのハッシュだけを足す（inline のスクリプトを広く許さない） |
| 通知 | メインが `dist/apps` を `fs.watch` し、`built.json` の版が変わったら全部の窓の画面へ `dev:app-built` を送る。画面は版ごとの URL（`?v=`）を import する |
| 差し替え | `replaceApp`（`system/src/apps.ts`）。起きている葉は suspend → 保存値 → dispose → 新しい版を mount。hidden の葉は古い版を止めて suspended に落とすだけで起こさない。suspended の葉は触らず、見えたときに新しい版で開く。落ちて表示されている葉は、直した版で立ち上げ直す。通知は 1 つずつ順に処理する |
| 画面の作り直し | 差し替えが設定の回数（コントロールパネル「デバッグ」の「自動再読み込み」、既定 30。環境変数 `DURUN_OS_DEV_RELOAD_LIMIT` が勝つ）に達したとき、またはマニフェスト（コマンド・設定・イベントの宣言）が変わったとき。全部の葉を `flushLeaves` で保存してから、メインが `webContents.reload()` する。木と保存値はメインが持つので、同じ画面に戻る。宣言は起動のときに 1 度だけサーバーとメインへ送るため、変わった版は差し替えずに作り直す |
| 設定の名前 | 分野「デバッグ」に項目「自動再読み込み」、値の単位は「回」。項目名は名詞、回数は unit で値の側に出す決まり（設定の項目名の節）に揃える。先例は VS Code の「Developer: Reload Window」（再読み込みの語）。開発者向けの設定は VS Code も Chrome の DevTools の設定も常に出すので、DURUN_OS_DEV の有無で出し分けない（効くのは開発モードのときだけ） |
| 読めない版 | 構文エラーなどで import できない版は捨てて、動いている版を残す |

## 隔離とメモリ

| 段階 | 追加のメモリ | 防げるもの | 使いどころ |
|---|---|---|---|
| 同じ realm とエラー境界 | ほぼ無し | 描画中の例外 | 既定。自作のアプリ |
| Worker | スレッド 1 つ分 | 重い計算で画面が止まること | 重いロジック |
| 同一オリジンの iframe | realm 1 つ分 | グローバルの汚染 | グローバルを汚す OSS |
| WebContentsView（別プロセス） | 25MB 以上 | クラッシュと無限ループ | 外部サイトのブラウザペインだけ |

- アプリが落ちたら、エラー境界でその葉だけを「再読み込み」の表示に替える。画面全体が固まったら、メインプロセスがレンダラーを作り直し、レイアウトの木と保存値から戻す。
- 見えない葉は 2 段で休ませる。hidden は DOM を残して描画と購読を止める。suspended は dispose して保存値だけを残す（VS Code の webview と同じ）。裏に回って一定時間たった葉を suspended に落とす。ターミナルのように落とせないアプリは、マニフェストで `keepAlive` を宣言する。ブラウザペインも同じ扱いで、ビューを閉じて URL から開き直す。ただし、セッションに貸しているペインは休ませない。
- 先行事例: Slack はワークスペースごとのプロセスをやめ、1 つのプロセスの中でストアを分けた。VS Code はレンダラーをウィンドウごとに 1 つにしている。
- OSS 部品: xterm.js の WebGL は、見えているターミナルにだけ付ける（WebGL のコンテキストには上限がある）。エディタの既定は CodeMirror 6 にする。Monaco は gzip 後 5MB あり、Replit と Sourcegraph は CodeMirror 6 に移った。

### 見えない葉の休み方（実装で決めたこと）

先行事例は VS Code の webview（隠れたら DOM を捨て、見えたら状態から作り直す）と Android のライフサイクル（裏に回って一定時間たったものを手放す）。新しく決めたのは次の点。

| 項目 | 決めたこと |
|---|---|
| 段階 | active → hidden → suspended。例外で止まった葉は failed で、休みの段階とは別に扱い、再読み込みを押すまで動かない |
| hidden にする時 | 葉の要素が置き場へ戻った時。木の組み替えで hide の直後に show が来ても、アプリには見え方の変化を渡さない |
| hidden の間 | 要素は残し、`inert` を付け、`ctx.onVisible(false)` を配る。アプリは描画・タイマー・購読をここで止める |
| suspended に落とす | 裏に回ってから 5 分（`DEFAULT_SUSPEND_AFTER_MS`、Android がキャッシュしたプロセスを手放す目安に合わせた）。5 秒ごとに調べる。`keepAlive: true` のアプリは落とさない |
| 落とす手順 | `suspend()` の値を保存 → `dispose()` → 要素の中身を空にする。要素は置き場に残し、見えたら保存値と最新の Intent で mount し直す |
| ブラウザペイン | ホストが WebContentsView を閉じ、URL は葉の Intent が持つ。mount のたびに `pane.resume` で開き直す（開いていれば何もしない）。ホストは、見せたことのない葉と休んでいる葉のビューを持たない |
| 貸しているペイン | 画面は PaneView の lease で追い、ホストも `pane.suspend` で断る。貸している間は待ち時間を数え直し、返した時点から待つ |
| 起きているかの問い | `isLeafAwake(leafId)`。active だけが真で、hidden・suspended・failed は偽。イベントの配信はこの関数で宛先を絞る |
| エラー境界 | `ctx.fail(error)`。sdk の `AppBoundary`（Preact の `componentDidCatch`）が描画中の例外を渡し、mount の例外はシステムが捕まえる。その葉だけを「再読み込み」の表示に替える。落ちたアプリの `suspend()` は呼ばず、保存値を壊さない。続けて 2 回落ちたら、次の再読み込みは保存値を捨てて初期状態で開く（Android が起動の繰り返しを止めるのに倣う） |
| 測り方 | `Metrics.leaves`（active / hidden / suspended / failed の数）をメモリ・プロセス数と並べて出す（`DURUN_OS_LOG_METRICS=1`）。ブラウザペイン 5 つが hidden の状態は約 1050MB、suspended に落とすと約 510MB、1 つ起こすと約 615MB（Electron の workingSet の合計、このマシンでの 1 回の計測） |
| 時計 | `configureLeaves({ now, suspendAfterMs })` で差し替える。テストと、短い待ちで試すときに使う |

## WASM の使いどころ

アプリ全体を WASM にするのではなく、アプリの中の「エンジン」に使う。

| 観点 | 判断 |
|---|---|
| 他の言語の OSS | 利点が大きい。C、C++、Rust のライブラリ（SQLite、tree-sitter、FFmpeg など）を画面の側で使える |
| 速さ | 計算が重い部分（デコード、構文解析、差分）では速くなる。UI は DOM の操作が中心で、WASM から DOM を触るには JS を経由するので、速くならない |
| 隔離 | 線形メモリの中に閉じるので、第三者のコードを安全に動かせる。Figma はプラグインを WASM の上の JS の VM で動かしている。Zellij のプラグインも WASM |
| 代償 | 配布サイズとメモリが増える（モジュールごとに線形メモリを持ち、縮まない）。GC を持つ言語（Go、C#）はランタイムを抱えて重い。デバッグがしにくい |

方針:

- アプリの入口（`mount`）は JS のままにし、重い処理だけを Worker の中の WASM に置く。
- 他の言語の OSS を使う道は 3 つあり、部品に合わせて選ぶ。画面の側の WASM、サーバー側のネイティブモジュール（いまの node-pty、lindera）、外部のプロセス（いまの flac、llama-server）。
- 第三者のアプリを載せる日が来たら、そのアプリのロジックを WASM に閉じ込める。

## ブランチの進め方

- 作業は main から `feature/...` か `fix/...` を切り、PR は main に向ける。`durun-dashboard/` には手を入れない。
- `durun-dashboard/` のコードは持ち込まない。先行事例として読み、durun-os の中で書き直す（過去の技術負債を持ち込まないため）。

### durun-os の中で durun-os を開発する

durun-os の会話の窓からセッションに指示して、durun-os そのものを直させる。会話を動かしている durun-os と、直している durun-os を分ける。

先行事例から採るもの:

| 先行事例 | 採ること |
|---|---|
| VS Code の拡張の開発（Extension Development Host） | 使っている窓とは別の窓・別の設定で、開発中のものを起こして試す |
| Chromium の `--user-data-dir`、Electron の `userData` | 試す側のデータを別のディレクトリに置き、普段のデータを汚さない |
| git worktree | 会話ごとに作業ツリーを分け、動いている版のファイルを書き換えない |

決まり:

| 決まり | 理由 |
|---|---|
| 会話を動かす durun-os は main のチェックアウトで起動し、開発の間は触らない（`pnpm install` もビルドもしない） | 動いている Electron とサーバーのファイルを消すと、会話の窓ごと落ちる |
| セッションの作業フォルダは worktree にし、ブランチは main から切る | 並行する会話と、動いている版の両方とぶつからない |
| 変更は、worktree の中で別のポートとデータの sandbox を起こして試す（`DURUN_OS_PORT=7351` など、`DURUN_OS_DATA_DIR`・`DURUN_OS_USER_DATA`・`CLAUDE_CONFIG_DIR` を一時ディレクトリへ） | 試す側の窓が、動いている版の保存値と会話を書き換えない |
| 画面の確かめは `DURUN_OS_SHOT` と `DURUN_OS_EVAL` で撮り、本物のマウスとキーボードは人間が触る | 人間が同じ PC で作業している |
| 立てた sandbox は、試し終えたら止める | 残るとポートとメモリを取り続ける |
| マージした変更を使うときは、人間が main を取り込んで、動いている durun-os を起こし直す | 起こし直しても持つセッションは次の送信で resume して続く（`pnpm session-check` の「続き」の項目）ので、会話は失われない |

一通り試す手順は README の「durun-os の中で durun-os を開発する」。

## ディレクトリの構成

`claude-marketplace/durun-os/` に、層ごと・アプリごとのパッケージを pnpm workspace で並べる。アプリを作る AI には、アプリ 1 本と sdk だけを読めば足りる形にする。ファイルを読むのは禁じず、入れ子の CLAUDE.md で読む範囲を案内する（柔らかい制限）。ソースコードの依存は検査で止める（固い制限）。

```
durun-os/
  CLAUDE.md         どこを読むか、層と依存の向き
  sdk/              アプリが使ってよいものの全部（型、defineApp、部品の入口）
  ui/               部品
  system/           レイアウトの木、アプリの登録と mount、ペインの生かし方。ホストとの約束は types.ts
  shell/            XP の枠とタスクバー。どのアプリを載せるかは決めない
  hosts/electron/   メイン、preload、ブラウザペイン、保存。画面の入口がアプリの一覧を持つ
  apps/<id>/        アプリ 1 本。CLAUDE.md、src/（宣言・モデル・ビュー・style.css）
  server/           資源の持ち主。MCP の入口とホストとの道。ほかのパッケージに依存しない
  mocks/            1 つ目のモック
  docs/             この設計書、レビュー、引き継ぎ
```

| 先行事例 | 採るもの |
|---|---|
| VS Code の `vscode.d.ts` | アプリが触れる面を sdk 1 枚に絞る。アプリの依存は `@durun-os/sdk` だけ |
| Claude Code の入れ子の CLAUDE.md | `apps/` で作業すると、アプリ向けの CLAUDE.md が読まれる |
| movie-maker/ui（社内） | pnpm workspace で theme・sdk・shell・panels を別パッケージにする |
| JupyterLab の `packages/*` | 層とアプリを同じ並びのパッケージにする |
| VS Code の層の import 規則（lint の `code-import-patterns`） | 層ごとに import してよい先を表に書き、検査で落とす |

新しく設計するもの: サーバーをほかのパッケージから切り離し、ホストとの約束（`server/src/protocol.ts`）だけを型で共有する。

### 依存の検査

`pnpm check` が `scripts/check-deps.mjs` を走らせ、次の表に無い依存を落とす。調べるのは各パッケージの `src/` と `test/` の import と、`package.json` の依存。パッケージの外を指す相対パスも落とす。

| パッケージ | durun-os の依存 | 外のモジュール |
|---|---|---|
| `apps/*` | `sdk` | preact |
| `sdk` | `ui` | — |
| `ui` | — | preact |
| `system` | `sdk` | — |
| `shell` | `system`、`sdk` | preact |
| `hosts/electron` | `sdk`、`system`、`shell`、`server`（約束の型だけ）、`apps/*` | electron、Node の組み込み |
| `server` | — | Node の組み込み |

テストは Node の組み込み（`node:test` など）を使ってよい。dependency-cruiser や eslint-plugin-boundaries を使わないのは、TypeScript 7 の JS の API に頼らず、表 1 枚で済む規模だから。

## MCP のツール

MCP のツールは `durun-os` 1 つだけにする。命令は CLI と同じ階層で書き、セッションは `command` に「<範囲> <操作>」を、引数を `args` に渡す。セッションの文脈に載るツールの定義を、アプリが増えても 1 つ分に保つため。

### 命令の決まり

```
durun-os help                    範囲の一覧
durun-os <範囲> help             その範囲の操作と引数
durun-os <範囲> <操作>           操作を呼ぶ。引数は args に渡す
```

- 段は 2 つで固定する。3 段目は作らず、細かい違いは引数で表す。
- 範囲はアプリの id（`browser`、`notes` など）か、OS 全体の命令をまとめる `os`。
- 操作は動詞で、小文字とハイフンだけ（`snapshot`、`next-file`）。`help` は予約する。
- アプリのマニフェストの `commands` の id は操作だけを書き（`next-file`）、範囲はアプリの id から決まる。キー、MIDI、ワークフローからも同じ「<アプリの id> <操作>」で呼ぶ。
- 名前の決まりは、サーバーが登録するときに確かめて落とす（`server/src/commands.ts`）。

| 先行事例 | 採るもの |
|---|---|
| git、gh、kubectl | 名詞（範囲）の下に動詞（操作）を置く 2 段の階層。`help` で下の段を一覧する |
| durun-dashboard の `mm_tool`、`fl_gopher` | 1 つのツールで、相手側の多くの操作を名前で呼び分ける |
| Atlassian の MCP サーバー | よく使う少数のツールだけを並べ、ほかは `discover` で探して `execute` で呼ぶ。durun-os では `help` が discover に当たる |
| VS Code のコマンド | 操作に、拡張の名前で区切った id を付け、どの入口からも同じ id で呼ぶ |
| Playwright MCP（避ける例） | 操作ごとに 20 以上のツールを並べ、どのセッションの文脈にも定義が載る |

いまある範囲:

| 範囲 | 操作 | 答える場所 |
|---|---|---|
| `os` | `apps`（載っているアプリと命令の数）、`windows`（デスクトップと外の窓ごとの葉の一覧、JSON）、`open`・`close`・`switch-desktop`（「エージェントが窓を動かすときの決まり」） | `apps` はサーバー、ほかはホストのメインの木 |
| `context` | コンテキストの資料、タスク、メモ、会話（`context.md` の「MCP の命令」） | サーバー |
| `review` | `request`・`cancel`（「レビューの依頼」） | サーバー |
| `browser` | 人間が貸したペインを操作する 6 つ | ホストのメイン（`webContents.debugger`） |
| アプリの id | マニフェストの `commands` | 画面のシステム層が、キーと同じく起きている葉へ届ける |

#### アプリの命令の中継（実装で決めたこと）

先行事例は VS Code の contribution points（宣言だけで、コマンドパレットとキーとほかの拡張から呼べる）と、Language Server Protocol の `workspace/executeCommand`（id と引数を送り、結果を返す）。

```mermaid
sequenceDiagram
  participant A as セッション
  participant S as サーバー
  participant M as ホストのメイン
  participant R as 窓の画面
  R->>M: 載せたアプリと commands（ホストの窓の画面だけ）
  M->>S: POST /api/host/commands（つなぐたびに送り直す）
  A->>S: durun-os notes focus-input
  S->>M: SSE で CommandCall
  loop ホストの窓、外の窓の順
    M->>R: command:call
    R->>R: invokeCommand（自分の起きている葉へ）
    R-->>M: command:reply（受ける葉が無ければ次の画面へ）
  end
  M-->>S: POST /api/host/reply/<id>
  S-->>A: 結果
```

| 決めたこと | 内容 |
|---|---|
| 表の持ち主 | 画面が載せたアプリを知っているので、表は画面 → ホスト → サーバーと送る。サーバーは写しを持ち、ホストが切れたら捨てる。help に出る命令は、そのとき呼べるものだけになる |
| 道 | ペインの操作と同じ SSE と reply の 1 本に、`type`（`pane`・`command`・`os`）で載せる。経路を増やさない |
| 受ける画面 | メインが、ホストの窓、外の窓（木の `outer` の順）の順に 1 つずつ渡す。画面は自分の葉にだけ届け、受ける葉が無い（`noTarget`）ときだけ次の画面へ回す。同じ呼び出しを 2 つの画面で実行しないため。キーの「手前の葉から」と同じく、いまのデスクトップを先に見る |
| 呼べるもの | アプリのコマンドだけ。システムのコマンド（`edit.undo` など）は MCP から呼ばせない |
| 結果 | 関数が文字列を返せば、それを結果として返す。`false` と、起きている葉が無いときは理由を返す。例外はエージェントには理由として返し、人間の操作では投げ直す |
| `confirm` | 人間の確認の画面ができるまで、人間以外の呼び手には断る。help にもそう書く |
| 待ち | 画面 1 つあたり 5 秒、サーバーは 30 秒で打ち切る。ホストがいなければすぐ断る |
| 名前の検査 | 範囲 `os` を名乗るアプリと、名前の決まりに合わない操作は、サーバーが受け取るときに落とす |

#### エージェントが窓を動かすときの決まり

書く操作の引数はアプリの名前と id だけにする。置き場所は取らず、木の `openIntent` の決まりで決める。呼べるのは durun-os が起動した会話だけで、してよい操作かはホストのメインが木を見て決める（`system/src/agentWindows.ts`、`hosts/electron/src/main/osCalls.ts`）。

| 操作 | 引数 | 決めたこと |
|---|---|---|
| `open` | `app`、`target`、`title` | 開いた葉の id を返し、葉に開いた会話（`by`）を持たせる。端末は開けない（開いた瞬間にキーの送り先を取るため）。コンテキストが閉じていれば断る |
| `close` | `window` | 閉じられるのは、自分が開いた葉と、自分のコンテキストの葉だけ。会話と端末の葉は閉じられない。ブラウザと「差分」の葉は、自分が開いたものだけを閉じられる（ページへの入力と書きかけの指摘は undo で戻らないため） |
| `switch-desktop` | `desktop` | 毎回、会話の題名を添えて画面で人間に尋ねる。「実行」のときだけ移る。20 秒答えが無ければ取り下げる |

- `open` の開く場所は、今のデスクトップと外の窓にある同じコンテキストの葉の隣（会話の葉を優先する）。無ければ今のデスクトップの窓の奥に浮かせ、人間の手前の窓とキーの送り先を奪わない。`context open` も同じ置き方にする。
- `open` と `close` は undo に積むので、人間の「元に戻す」で戻る。`switch-desktop` はデスクトップを替えるだけの操作なので積まない。

倣ったもの: 置き場所は `context open`、確認は MIDI・OSC の `confirm` のダイアログ。

#### レビューの依頼（範囲 `review`）

会話が実装を終えたときに、人間に差分を見てほしいと頼み、人間がアプリ「差分」で行への指摘か「指摘なし」を返す。先行事例は durun-dashboard の `request_review` と、GitHub の PR のレビュー（記憶に基づく）。

| 点 | 決めたこと |
|---|---|
| 引数 | `summary`（1000 文字まで）と、`from`・`to`（どちらのコミットも含む範囲）か、`compare`（`比較元...比較先`。2 つの分岐点から比較先まで）か、`base`（`head` か `branch`。省くと `branch`） |
| 返り方 | 記録してすぐ返る（命令は 1 回の JSON で返す決まりのため）。人間の答えは、会話への人間の発言として届き、頼みが消える |
| 範囲 | 頼んだ時点でコミットの id に替えて持ち、以後は id だけを git に渡す。`-` で始まる値、空白、`:`、`..`、201 文字以上は断る。変更が無ければ頼めない（`server/src/changeRange.ts`） |
| 持ち方 | 会話ごとに 1 つで、もう一度頼むと替わる。会話の表と同じ SQLite の `review_requests` に置き、資源 `reviews` で配る。引き継ぐと次の会話の頼みになり、会話を破棄すると消える。アーカイブとゴミ箱の会話の頼みは残すが、要対応に数えない |
| 取り消し | 会話が `review cancel` で取り消す。会話に送らずに人間が片付ける操作は無い |
| 指摘なし | 頼まれた範囲の差分が出るまでと、指摘や書きかけがある間は押せない |

#### 呼び手の決め方

durun-os が起動した会話の MCP の URL は `/mcp/<会話の id>`。id は `context list` で誰でも読めるので、id だけでは呼び手を決めない。

- プロセスを起動するたびに会話ごとのトークン（乱数）を作り、SDK の `mcpServers` の `headers` で渡して、定数時間で照合する。合わなければ 401（`server/src/token.ts`）。
- トークンはサーバーのメモリにだけ持ち、表にもログにも書かない。サーバーを起こし直すと、次の起動で新しいトークンを渡す。それまでは、前のプロセスの呼び出しを断る。
- `headers` は `mcpServersDelivery: 'initialize'` で標準入力から渡し、コマンドラインに載せない（Claude Code 2.1.326 以上が要る）。
- 守れるのは、URL の id の差し替えまで。`native-token` を読める相手（道具が使う `/api/host/mcp-token` でトークンを取れる）と、プロセスのメモリを読める相手には効かない。Claude Code 自身がヘッダーの値をデバッグログに書くかは確かめていない。
- URL に id の無い `/mcp` は、`x-claude-pid` で呼び手を決める。ペインの貸し先にだけ使う。

## モック

人間が触って OK を出してから本実装に進む。

1 つ目のモック（`mocks/native-mock/`、できている）:

- セッションのチャットとブラウザペインを並べた作業場の配置
- ブラウザペインと XP 風のメニュー・ダイアログの重なり（上の 3 案）
- ネイティブ通知から該当のセッションへ飛ぶ流れ
- 外のスクリプトから CDP でペインを操作する流れ
- 起動時間とメモリ

2 つ目のモック（全層を通した試作。できている）: 1 つの機能を、画面・メイン・サーバー・MCP の全部の層に通して最小限だけ作る。機能は「人間がペインをセッションに貸し、エージェントが操作し、再起動しても戻る」。このコードがそのまま durun-os の各パッケージの始まりになった。

- 構成: Electron のホスト、新しいサーバー、`free` と `split` だけのシェル。
- 葉: 互換のマニフェストで包んだセッションのチャット、エージェント用のパーティションで開くブラウザペイン、新しい契約（`defineApp`、`storage`、`stateVersion`）で書いたメモ。
- 流れ: 人間がペインを期限付きで貸す → メインが `webContents.debugger` で、貸したペインだけを MCP ツールに見せる → セッションが操作する → 返却か失効 → レイアウトの木を保存して再起動し、戻す。
- 入れないもの: Web Components の UI キット、MIDI、WASM、並べ方の登録、セッションの Lease、URI、`hosts/web`。

2 つ目のモックで決めたこと（人間が触って OK を出すまでは仮）:

| 決めること | 決めた形 | 先例 |
|---|---|---|
| システム層の置き場所 | 木の権威はメイン。木は素の TS（`system/src/layout.ts`）で、アクションを `reduce` に通す。画面側（`system/src/apps.ts`）は、アプリの登録と mount、保存値の版の照合、ペインの生かし方を持つ | VS Code（メインがウィンドウを持つ）、Wave Terminal（アクション） |
| サーバー | `durun-dashboard/server` を使わず、`durun-os/server` に新しく書く。ポートは 7340、データは `~/.durun-os` | — |
| サーバーの守り | 起動ごとのトークンを `DURUN_OS_DATA_DIR/native-token` に置き、`/api/host/*` は `x-durun-token` で照合する。MCP の呼び手は「呼び手の決め方」の節 | Jupyter のトークン |
| ペインの守り | エージェントは CDP を直に触らず、`durun-os browser` の 6 つの操作（snapshot・navigate・click・type・scroll・screenshot）だけを使う。中で使う CDP のメソッドは許可リスト（Runtime、クッキー、Storage は入れない。`Page` は `captureScreenshot` だけ）。貸し出しの権威はメインで、サーバーとメインの両方で照らす。貸し出しは保存せず、再起動で消える。ペインは `persist:agent-pane` のパーティションで開き、サーバーとダッシュボードのオリジン、`app://` へは移らせない | Chrome 拡張の `activeTab`、Playwright MCP のアクセシビリティツリーと ref |
| 重なりの方式 | A（スクリーンショット差し替え）。判定と、替えている間に窓の外へ出すことは「作業場の構成」の節 | VS Code |
| 木と保存値の形 | 木は「作業場の構成」の節の `LayoutDoc` に、`free` は矩形と重なり順、`split` は向きと比率を `props` に持つ。開き直す値（URL、セッションの id）は葉の Intent に書く。アプリの保存値は葉の id ごとに `{ version, value }` で持ち、版が違えば `migrate` に通す | iOS の scene、Android の保存値 |
| サーバーを `utilityProcess` に載せるか | 載せない。別のプロセスのままにする | — |

測った値（Windows 11）: 起動してから操作できるまで 243〜401ms（初回だけ 908〜933ms）、枠の切り替え 13〜31ms、メモリ 460〜630MB（互換のチャットにダッシュボードの画面全体を載せると 1.2GB）。

2 つ目のモックで分かった課題:

- 互換のチャットは、iframe にダッシュボードの画面全体が入る。セッション 1 つだけを出す道が要る。
- 本物のセッションから `durun-os` を呼ぶには、プラグインの `.mcp.json` に durun-os のサーバーを足す必要がある。Windows では headersHelper の `$PPID` が claude の PID にならないので、呼び手の決め方も要る。
- 隠れた窓でも操作できるよう、Chromium の `CalculateNativeWinOcclusion` を切った。その分、裏でも描画し続ける。
- ペインの上でドラッグを離したときの直しは、本物のマウスでは確かめていない。

3 つ目のモック（できている。人間が触るのを待っている）: シェル層、デスクトップ（Windows の複数のデスクトップと同じ）、レイアウトの木の組み替え。中身は「作業場の構成」の「組み替えの手触り」の節。木の版を 2 に上げ、版 1 の保存は起動のときに上げる。

その次のモック: xterm.js と CodeMirror 6 の葉、アプリの差し替え、葉を休ませたときのメモリ。

目標の値: 起動してから操作できるまで 1 秒以内、葉の切り替え 100ms 以内、アプリ 1 本を開くごとのメモリの増分を記録する。

# ダッシュボードのネイティブ版 設計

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

固定でかかるのはメイン、GPU、ネットワークの約 220MB。あとはプロセス 1 つごとに 25MB 以上かかるので、規模が大きくなったときに効くのはプロセスの数になる。20 本のアプリを別々のプロセスに載せると、空に近くても 500〜660MB 増える。計測は `native-mock` の `pnpm metrics` でやり直せる。

### 先行事例

| 事例 | 学ぶこと |
|---|---|
| VS Code の統合ブラウザ（2026 年 7 月 GA） | 中身は WebContentsView。メニューやダイアログが重なるときはビューを隠し、スクリーンショットに差し替える。CDP は生で出さず、プロキシが複数のビューを 1 つのブラウザに見せる。チャットセッションごとに Playwright を 1 本つなぐ。人間が共有したページだけをエージェントに見せる。今回の要件に最も近い |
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

フレームワークを替えるときに書き直すのは、アプリのビューとシェル層だけにする。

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
export const manifest = {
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
  // 外から呼べる操作。キー、MIDI、OSC、ワークフロー、セッションから同じ名前で呼ぶ
  commands: [
    { id: "pr-review.nextFile", title: "次のファイル", args: [] },
    { id: "pr-review.approve", title: "承認", args: [], confirm: true },
    { id: "pr-review.scroll", title: "スクロール", args: [{ name: "amount", type: "number", range: [-1, 1] }] },
  ],
  // ほかのアプリと交わすイベント
  events: { emits: ["pr.reviewSubmitted"], subscribes: ["session.branchChanged"] },
  // 借りる資源。セッションに書き込むアプリは、借りている間だけ書ける
  resources: [{ type: "session", access: "send", optional: true }],
  // 使う認証。値はアプリに渡さず、システムが要求に付けて送る
  auth: [{ provider: "github", scopes: ["repo"] }],
} satisfies AppManifest;

// アプリの入口。Preact に縛らず、DOM の要素を受け取って描く。
type AppModule<S> = {
  mount(el: HTMLElement, ctx: AppContext<S>): { suspend(): S; dispose(): void };
};

type AppContext<S> = {
  intent: Intent;
  state: SavedState<S>;
  frame: FrameApi;   // 枠と、システムが描く UI に渡す値（「アプリの UI」の節）
  ui: UiApi;         // ダイアログ、通知、コンテキストメニュー
  onResize(fn: (w: number, h: number) => void): void;
  onVisible(fn: (visible: boolean) => void): void;
  host: Pick<Host, DeclaredCapabilities>;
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

### いまのコードとの差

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
  toolbar: ["pr-review.prevFile", "pr-review.nextFile", "-", "pr-review.approve"],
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
  onCloseRequest(fn: () => boolean): void;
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

- フレームワークに縛られないよう、Web Components で作る（`<xp-button>` `<xp-list>` `<xp-tree>` `<xp-table>` `<xp-tabs>` など）。Preact からも、素の DOM からも同じに使える。
- 一覧、木、表は仮想化を組み込み、長いデータでも速さを保つ。
- 手早く作りたいアプリのために、Raycast に倣った「決まった画面」（List、Detail、Form）も用意する。データを渡すだけで作れ、将来のスマホアプリでも同じデータで描ける。使うかどうかはアプリが選ぶ。

### 3. 独自の描画とトークン

- 色、余白、文字、角丸、枠線はデザイントークン（CSS 変数）だけを使う。スキン（XP、ライト、ダーク）はトークンの値を替えて切り替える。
- アプリの CSS は Shadow DOM か名前空間で閉じ、ほかのアプリやシェルに漏らさない。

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

### 周辺機器とネットワークからの操作（MIDI・OSC）

| 先行事例 | 採るもの |
|---|---|
| VS Code のコマンドとキー割り当て | 操作はすべて名前の付いたコマンドにし、キーの割り当ては「入力 → コマンドと引数」の表にする。`when` の条件で、どの場面で効くかを決める |
| Ableton Live の MIDI Map | 割り当てモードで画面の操作対象を選び、つまみを動かすと割り当たる（MIDI learn） |
| Stream Deck の SDK | 操作の種類をマニフェストで宣言する。機器のボタンにアプリの状態（点灯、表示）を返せる |
| Bitfocus Companion、TouchOSC | OSC と MIDI を、同じ割り当ての表で扱う |

新しく設計するもの:

- ホスト層の「入力機器」に、キーボード、グローバルショートカット、MIDI、OSC を並べる。どれも「入力 → コマンドと引数」の同じ表で割り当てる。MIDI と OSC の受信は、いまの `server/flMidi.ts` と同じくサーバー側に置く。
- つまみやフェーダーの値は、コマンドの引数の `range` に合わせて変換する。
- 機器へ返す出力（LED、表示）は、コマンドの状態としてアプリが返し、システムが機器へ送る。
- 割り当ての画面は、Ableton の MIDI learn に倣う。

### 認証情報

| 先行事例 | 採るもの |
|---|---|
| VS Code の SecretStorage と AuthenticationProvider | 秘密は OS のキーチェーンに置く。拡張は「このプロバイダのこのスコープ」を求め、人間が許すと使える |
| Electron の `safeStorage` | OS のキーチェーンで暗号化して保存する |
| 1Password の `op run` | 秘密を使う側に見せず、実行の直前に環境変数として渡す |
| Chrome 拡張の `activeTab` | 人間の操作をきっかけに、一時的に権限を渡す |

新しく設計するもの:

- 秘密はアプリにもエージェントにも渡さない。システム層の「認証の仲介」が、要求の送り先に合わせて付ける。API キーは要求のヘッダーに、ブラウザのログインはパーティションのクッキーに入れる。
- ブラウザの認証は、人間がブラウザペインで一度ログインし、そのパーティションを作業場で使い回す。
- エージェントに使わせるときは、「このペインをセッションに渡す」と同じく、人間の操作で期限付きに貸す。エージェントは、認証を付けた要求やペインの操作をシステムに頼む。

### アプリの横断とセッションの交通整理

| 先行事例 | 採るもの |
|---|---|
| Android の Intent と AudioFocus | 開く要求は Intent でシステムが解決する。1 つしか使えない資源（音声の出力）は、システムが貸し出し、取り上げるときは前の持ち主に知らせる |
| Kubernetes の Lease | 期限付きで借り、更新しなければ手放したとみなす |
| VS Code の contribution points | 「このイベントを受ける」「このコマンドを出す」をマニフェストで宣言する |

新しく設計するもの:

- **イベント**: アプリは `events.emits` と `events.subscribes` を宣言し、システムが配る。セッションと PR の連携は、`session.branchChanged` を PR レビューが受ける形で書く。
- **ワークフロー**: ワークフローも Intent とコマンドを出すだけの利用者として扱う。アプリを起動したいときは Intent を出す。
- **セッションの交通整理**: Claude Code のセッションは資源として扱う。読むのは誰でもでき、送るにはシステムから借りる。借りている間、ほかのアプリの送信は待たせるか、持ち主に知らせる。人間の入力はいつでも割り込める。いまの `ticket_sessions` や担当セッションの仕組みを、この貸し出しに集める。

### クライアントとサーバーの役割分担

| 先行事例 | 採るもの |
|---|---|
| VS Code Remote の `extensionKind` | 拡張を、画面の側（ui）とファイルのある側（workspace）のどちらで動かすかを宣言する。同じ PC なら両方が同じ場所に来る |
| VS Code の `asWebviewUri`、ファイルシステムプロバイダ | 資源を URI で名指しし、読み方はシステムが決める |
| Plan 9 の名前空間 | 資源の居場所を、名前の付け方で隠す |

新しく設計するもの:

- アプリは資源を URI（`file:` `session:` `pr:` など）で名指しし、読み方はシステムが選ぶ。同じ PC なら、Electron のカスタムプロトコルで直接ストリームする（Range 要求に応え、動画をそのまま再生できる）。将来スマホなど別の端末から開くときは、同じ URI を HTTP で転送する。
- アプリの部分は `parts.ui` と `parts.service` に分けて宣言する。機器、外部のプロセス、重い読み書きは service に置く。同じ PC なら、ui から service への呼び出しは IPC で直接つなぐ。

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
type LayoutNode =
  | { id: string; kind: "leaf"; app: AppId; intent: Intent; life: "active" | "hidden" | "suspended" }
  | { id: string; kind: string; props: unknown; children: string[] };
type LayoutDoc = { version: 1; root: string; nodes: Record<string, LayoutNode> };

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
- 並べ方そのものも、アプリと同じく後から足したり拡張したりできるようにする。`ContainerKind` をマニフェストで登録し、アプリと同じ単位でビルドして差し替える。
- 埋め込むエディタの既定は CodeMirror 6 にする。

## アプリ単位のビルドと差し替え

- `apps/<id>/` を 1 つのパッケージにし、アプリごとに ESM へビルドする。型検査は `tsc -b` のプロジェクト参照で、アプリごとに分ける。
- `preact` とシステムの API はビルドに含めず、import map で 1 つのコピーを指す（JupyterLab の `singleton` と同じ考え）。20 本が同じリポジトリにあるので、Module Federation は使わない。
- 動かしながらの差し替えは、システム層が次の順で行う。状態をシステムに置いて作り直す方式（VS Code の webview、Obsidian）。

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

## 隔離とメモリ

| 段階 | 追加のメモリ | 防げるもの | 使いどころ |
|---|---|---|---|
| 同じ realm とエラー境界 | ほぼ無し | 描画中の例外 | 既定。自作のアプリ |
| Worker | スレッド 1 つ分 | 重い計算で画面が止まること | 重いロジック |
| 同一オリジンの iframe | realm 1 つ分 | グローバルの汚染 | グローバルを汚す OSS |
| WebContentsView（別プロセス） | 25MB 以上 | クラッシュと無限ループ | 外部サイトのブラウザペインだけ |

- アプリが落ちたら、エラー境界でその葉だけを「再読み込み」の表示に替える。画面全体が固まったら、メインプロセスがレンダラーを作り直し、レイアウトの木と保存値から戻す。
- 見えない葉は 2 段で休ませる。hidden は DOM を残して描画と購読を止める。suspended は dispose して保存値だけを残す（VS Code の webview と同じ）。裏に回って一定時間たった葉を suspended に落とす。ターミナルのように落とせないアプリは、マニフェストで `keepAlive` を宣言する。ブラウザペインも同じ扱いで、ビューを閉じて URL から開き直す。
- 先行事例: Slack はワークスペースごとのプロセスをやめ、1 つのプロセスの中でストアを分けた。VS Code はレンダラーをウィンドウごとに 1 つにしている。
- OSS 部品: xterm.js の WebGL は、見えているターミナルにだけ付ける（WebGL のコンテキストには上限がある）。エディタの既定は CodeMirror 6 にする。Monaco は gzip 後 5MB あり、Replit と Sourcegraph は CodeMirror 6 に移った。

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

- 挙動を変えないリファクタ（層の分離、capability への集約）は、小さな PR で main に入れる。
- ネイティブ固有のもの（Electron のホスト実装、モック）は `feature/native-app` に置く。

## モック

`native-mock/` に Electron の最小構成を置く。人間が触って OK を出してから本実装に進む。

1 つ目のモック（できている）:

- セッションのチャットとブラウザペインを並べた作業場の配置
- ブラウザペインと XP 風のメニュー・ダイアログの重なり（上の 3 案）
- ネイティブ通知から該当のセッションへ飛ぶ流れ
- 外のスクリプトから CDP でペインを操作する流れ
- 起動時間とメモリ

2 つ目のモック（案）:

- レイアウトの木: split・tabs・grid・free を入れ子にし、葉をドラッグで組み替える
- OSS 部品の葉: xterm.js のターミナルと CodeMirror 6 のエディタ
- アプリ単位のビルドと、動かしながらの差し替え（状態を保つか）
- 葉を suspended に落としたときのメモリの減り方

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

### サーバーとクライアントの分け方

同じ PC の中なら、プロセスを分けることによる遅さはほとんど無い。動いているダッシュボードで測ると、`/api/snapshot`（130KB）の往復は 3.5ms だった。その大半は JSON への変換と読み戻しで、同じプロセスの中で渡しても残る。Electron も画面とメインが別プロセスで、IPC でデータをコピーする。

- 同じプロセスにして効くのは、起動の速さと、サーバーの起動・終了の管理。
- 画面の速さを上げるには、SSE で毎回送っている全量のスナップショットを差分にする。長い一覧は仮想化する。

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
    M[マニフェスト] --- VM[モデル: 素の TS] --- V[ビュー: Preact]
  end
  subgraph shell["シェル層: XP の見た目"]
    direction LR
    SH1[ウィンドウ枠] --- SH2[タスクバー] --- SH3[スタートメニュー] --- SH4[デスクトップ]
  end
  subgraph system["システム層: 素の TS"]
    direction LR
    SY1[アプリ登録と起動] --- SY2[Intent の解決] --- SY3[ウィンドウの状態] --- SY4[状態の保存と復元] --- SY5[capability]
  end
  subgraph host["ホスト層"]
    direction LR
    H1[web 実装] --- H2[electron 実装]
  end
  server[Node サーバー]
  apps -- "AppContext だけを使う" --> system
  shell -- "状態を購読して描く" --> system
  system -- "Host の interface" --> host
  host -- "HTTP と SSE" --> server
```

| 層 | 持つもの | フレームワーク |
|---|---|---|
| アプリ | マニフェスト、モデル（状態と操作）、ビュー | ビューだけが Preact |
| シェル | ウィンドウ枠、タスクバー、スタートメニュー、デスクトップ、トースト。システム層の状態を購読して描くだけ | Preact |
| システム | アプリの登録と起動、Intent の解決、ウィンドウの位置・重なり・フォーカス、状態の保存と復元、capability の受け渡し | 素の TS |
| ホスト | 通知、クリップボード、保存、ブラウザペイン、ショートカット、トレイ、サーバーとの通信。`web` と `electron` の 2 つの実装 | なし |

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
  load: () => import("./PrReviewApp"),
} satisfies AppManifest;

type AppContext<S> = {
  intent: Intent;
  state: SavedState<S>;
  window: { setTitle(t: string): void; setBadge(n: number): void; onCloseRequest(fn: () => boolean): void };
  host: Pick<Host, DeclaredCapabilities>;
  open(intent: Intent): void;
};
```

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

## ブランチの進め方

- 挙動を変えないリファクタ（層の分離、capability への集約）は、小さな PR で main に入れる。
- ネイティブ固有のもの（Electron のホスト実装、モック）は `feature/native-app` に置く。

## モック

`native-mock/` に Electron の最小構成を置く。人間が触って OK を出してから本実装に進む。確かめること:

- セッションのチャットとブラウザペインを並べた作業場の配置
- ブラウザペインと XP 風のメニュー・ダイアログの重なり（上の 3 案）
- ネイティブ通知から該当のセッションへ飛ぶ流れ
- 外のスクリプトから CDP でペインを操作する流れ
- 起動時間とメモリ

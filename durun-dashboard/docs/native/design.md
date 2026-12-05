# ダッシュボードのネイティブ版 設計

## 狙いと捨てるもの

| 狙い | 中身 |
|---|---|
| 作業場の構築 | アプリ内にブラウザを埋め込み、セッションと並べて置く。セッションが埋め込みブラウザを操作し、人間はその様子を見ながら対話する |
| OS との連携 | ネイティブ通知（アクション付き）、トレイ、グローバルショートカット、複数ウィンドウ |
| 速さと軽さ | 起動と画面の切り替えを速くする |

捨てるもの: Tailscale 経由のリモートクライアント。リモートが要るときは、スマホのネイティブアプリとして別に考える。

## 技術スタック

### 推奨: Electron

決め手は 2 つある。

1. **埋め込みブラウザを外から自動化できる**。Chromium を同梱するので、Windows でも macOS でも、複数のブラウザペインを CDP で操作できる。Tauri の macOS（WKWebView）には CDP が無く、1 ウィンドウに複数の webview を置く機能も `unstable` のまま。
2. **Node サーバーをそのまま使える**。node-pty、MIDI、lindera のネイティブモジュールと、claude / gh の子プロセスを、Electron の Node で動かせる。ほかの候補はサーバーを別プロセスとして同梱する必要がある。

| 候補 | 埋め込みブラウザの自動化 | Node 資産 | 軽さ | 判断 |
|---|---|---|---|---|
| Electron | ◎ WebContentsView を複数置き、CDP で操作できる | ◎ そのまま | △ 配布サイズとメモリが大きい | 推奨 |
| Tauri v2 | △ Windows だけ CDP。複数 webview は unstable | △ サイドカー | ◎ | Windows 専用で軽さを最優先するなら |
| Electrobun（CEF） | △ CDP まわりが未成熟 | △ Bun | ○ | まだ早い |
| WebView2 + .NET | ○ | △ | ◎ | macOS を作れない |
| Qt / CEF 直 / Flutter / Slint | 実装量が大きいか、WebView が無い | ✕ | ○〜◎ | 対象外 |

軽さの不安への答え: Electron が重いのは配布サイズと常駐メモリで、画面の速さはレンダラー側のコードで決まる。Preact は軽いので、速さは「SSE の全量スナップショットを差分にする」「長い一覧を仮想化する」などの作りで出す。

### 先行事例

| 事例 | 学ぶこと |
|---|---|
| VS Code の統合ブラウザ（2026 年 7 月 GA） | 中身は WebContentsView。プロキシが複数のビューを 1 つの CDP ブラウザに見せ、チャットセッションごとに Playwright を 1 本つなぐ。人間が共有したページだけをエージェントに見せる。今回の要件に最も近い |
| OpenCode Desktop | Tauri から Electron へ移った。理由は WebKit の描画差、Windows でサイドカーの起動が遅く失敗すること、サーバーを Electron の Node で動かしたかったこと。今回とほぼ同じ悩み |
| Claude デスクトップの browser pane | WebContentsView と言われている。裏に回ったペインの描画が止まる問題がある（`backgroundThrottling`） |
| Cursor の内蔵ブラウザ | エージェントに MCP ツールとして操作させる |

## 層の構成

Windows XP の作りに倣い、カーネルにあたる Host 層と、Explorer にあたる Shell 層を分ける。上物のアプリは Shell と Host の API だけを使い、DOM や Electron を直接触らない。

```mermaid
flowchart TB
  subgraph apps["アプリ層（上物）"]
    direction LR
    A1[セッション] --- A2[PR] --- A3[ブラウザ] --- A4[メモ帳 ほか]
  end
  subgraph shell["Shell 層（Explorer にあたる）"]
    direction LR
    S1[ウィンドウ管理] --- S2[タスクバー・メニュー] --- S3[ダイアログ・トースト] --- S4[アプリ登録]
  end
  subgraph core["Core 層（フレームワーク非依存）"]
    direction LR
    C1[ストア・購読] --- C2[API クライアント] --- C3[純粋ロジック]
  end
  subgraph host["Host 層（カーネルにあたる）"]
    direction LR
    H1[web 実装: いまのブラウザ] 
    H2[electron 実装]
  end
  server[Node サーバー]
  apps --> shell
  apps --> core
  shell --> core
  shell --> host
  core --> host
  host --> server
```

| 層 | 持つもの | 先行事例 |
|---|---|---|
| Host | 通知、クリップボード、保存、ブラウザペイン、ショートカット、トレイ、外部で開く、サーバーとの通信。`web` と `electron` の 2 つの実装を持つ | VS Code の platform サービス、Ports and Adapters |
| Core | ストア（`subscribe` を持つ素の TS）、API クライアント、`*Steps.ts` などの純粋ロジック。Preact には薄いフック（`useStore`）でつなぐ | TanStack Query の core と adapter、nanostores |
| Shell | ウィンドウ、タスクバー、スタートメニュー、ダイアログ、トースト、アプリの登録表 | Windows XP の Explorer |
| アプリ | 画面の中身だけ。マニフェスト（名前、アイコン、開き方）を登録し、Shell から `AppContext` を受け取る | VS Code の拡張の contribution |

いまのコードとの差（調査の結果）:

- 各アプリが `Float.tsx` を直接 import して自分の枠を描いている。登録表と中身を分ける。
- localStorage が 23 ファイル、clipboard が 9 ファイル、location が 15 ファイルに散っている。Host の API に集める。
- `api.ts` が `toast` を import している。通信から UI への逆向きの依存を外す。
- `hooks.ts` の BroadcastChannel と Web Locks は、ブラウザのタブ間で SSE を 1 本にするための仕組みで、ネイティブでは要らない。
- `server/access.ts` などの Tailscale まわりは外す。Host/Origin の検査は DNS リバインディング対策として残す。

## 埋め込みブラウザ

- メインプロセスが WebContentsView を持ち、レンダラーは置き場所の矩形だけを Host に伝える。
- パーティションは作業場ごとに `persist:` で分け、ログインを保つ。
- セッションからの操作は VS Code に倣う。メインプロセスに CDP のプロキシを置き、ループバックだけで公開する。人間が「このペインをセッションに渡す」と決めたものだけを見せる。セッションには MCP ツールで渡す。

新しく設計が要る課題: WebContentsView は DOM の上に重なる。XP 風に重なるウィンドウやメニューが、ブラウザペインの上に出られない。案は次の 3 つで、モックで手触りを比べる。

1. メニューやダイアログを開く間だけ、ペインをスクリーンショットに差し替える
2. ブラウザペインを重ならないタイル配置に限る
3. メニューやダイアログを別の透明ウィンドウに出す

## ブランチの進め方

`feature/native-app` で進め、main で使っている人を困らせない。

## 次の段階: モック

AI では手触りを判断しにくいので、人間が触って OK を出してから本実装に進む。モックで確かめること:

- セッションのチャットとブラウザペインを並べた作業場の配置
- ブラウザペインと XP 風のウィンドウ・メニューの重なり（上の 3 案）
- ネイティブ通知から該当のセッションへ飛ぶ流れ
- 起動と切り替えの速さ

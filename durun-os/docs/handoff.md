# durun-os の引き継ぎ（2026-12-06）

## いまの状態

- 設計書を書き、専門家役のエージェントのレビューを受け、指摘を反映した。
- 2 つ目のモック（1 つの機能を全部の層に通して最小限だけ作った試作）のコードを、`durun-os/` の各パッケージ（sdk・ui・system・shell・hosts/electron・apps・server）に分けた。サーバーは新しく書いた。
- sandbox のサーバーとエージェント役のスクリプトで「貸す → MCP から操作 → 期限か返却 → 再起動で戻る」を通しで動かした。本物のセッションからは、まだ試していない。
- パッケージをまたぐ依存は `pnpm check`（`scripts/check-deps.mjs`）で止める。違反を 3 種入れて落ちることを確かめた。
- MCP のツールは `durun-os` 1 つにまとめ、命令は `durun-os <範囲> <操作>` の 2 段で呼ぶ（設計書の「命令の決まり」）。いまある範囲は `browser`。
- 人間は 2 つ目のモックを触り、ドラッグのちらつきと、離した後も付いてくる不具合を見つけた。直したが、ペインの上で離す場合は本物のマウスで確かめていない。人間が触って確かめるのを待っている。

## 再開のしかた

```
cd E:/git-repos/claude-marketplace/.claude/worktrees/native-slice/durun-os
pnpm install
pnpm check && pnpm test          # 型検査、依存の向き、テスト 12 件
DURUN_OS_AUTOLEND=sandbox-agent:5 pnpm sandbox   # 別のターミナルで pnpm agent
```

最後のコミットは 5e22e5d1（`feature/native-app`、push 済み）。

## 置き場所

| もの | 場所 |
|---|---|
| ブランチ | `feature/native-app`（push 済み、PR なし） |
| 作業ツリー | `E:/git-repos/claude-marketplace/.claude/worktrees/native-slice`（前の `native-app` は git の登録が消えたので作り直した） |
| durun-os | `durun-os/`（読む範囲の案内は `durun-os/CLAUDE.md`、起動と試し方は README） |
| 設計書 | `durun-os/docs/design.md`（「ディレクトリの構成」「依存の検査」「MCP のツール」「モック」の節が新しい） |
| レビュー | `durun-os/docs/review-1.md` |
| 1 つ目のモック | `durun-os/mocks/native-mock/` |
| 古いサーバーへの足し算 | PR #370 は閉じた（durun-os のサーバーに置き換えた） |

## 人間が決めたこと

| 決めたこと | 理由・補足 |
|---|---|
| Tauri は除外。React Native も外した | Tauri は「イマイチ」。RN は macOS で CDP が使えず、UI を全部書き直すことになる |
| 技術スタックは Electron の方向（最終の確定は 2 つ目のモックを触ったあと） | CDP を両 OS で使え、Node と OSS（xterm.js、CodeMirror）をそのまま使える |
| Node サーバーは別プロセスでもよい | 同じ PC なら遅くならない（130KB のスナップショットの往復が 3.5ms） |
| リモート（Tailscale）は捨てる | やるならスマホのネイティブアプリを別に作る |
| 新しく `durun-os/` として作る。サーバーも新しく書く | 過去の技術負債を持ち込まないため。`durun-dashboard/` のコードは先行事例として読むだけ |
| アプリを作る AI には、必要なものだけが見える形にする | ファイルを読むのは禁じず、入れ子の CLAUDE.md で案内する。ソースコードの依存は `pnpm check` で止める |
| MCP のツールは `durun-os` 1 つにし、命令は `durun-os <アプリ> <操作>` の一貫した階層にする | セッションの文脈を圧迫しないため。アプリの命令もこの階層に足す |
| OS 層は、見た目は XP、内部は現代の良い OS に倣う | 手本の中心は VS Code。Android、iOS、Fuchsia、Wayland から要点を採る |
| 自由配置も木の中に入れる。並べ方そのものも後から足せるようにする | 口は今決め、登録の仕組みは 5 つ目の並べ方が要るときに作る |
| エディタは CodeMirror 6 | 軽い。Replit と Sourcegraph が Monaco から移った |
| 独自の描画は禁止しない。共通パーツで作れるものを作り直すことだけを禁じる | 作り込みは大事 |
| 認証は自作せず、既成の仕組みを組み合わせる | IPC、起動ごとのトークン（Jupyter 方式）、`webContents.debugger`、`will-navigate`。HTTPS では解けない |
| UI キットは Preact の部品から始め、Web Components へ包み直せる形にする | レビューの指摘と、引っ越しやすさの折り合い（提案して異論なし） |

## 人間の好み（進め方）

- まず先行事例から学び、先行事例と新規設計を分けて説明する。
- UI/UX は人間が触って OK を出してから本実装に進む。モックは実物の最小構成で見せる。
- 返答は日本語で、結論から短く。選択肢は自信度 % つきで、判断材料を先に出してから聞く。
- 英語を直訳した造語（vertical slice →「縦切り」など）を使わない。何をするかを説明する言葉で書く。
- 設計書の mermaid は mermaid-cli で PNG にして崩れを確かめてから載せる。
- 人間が同じ PC で作業しているので、本物のマウスやキーボードを動かす確かめ方はしない。画面は `DURUN_OS_SHOT` で撮り、操作は `DURUN_OS_EVAL` で試す。

## 次にすること

1. セッションを durun-os のサーバーにつなぐ方法を調べ、案を出して人間に聞く（下の「まだ決めていないこと」の 1 つ目）。
2. 人間が durun-os を触った結果を反映する（README の「触ってほしいこと」）。
3. 2 つ目のモックで分かった課題（設計書の「モック」の節）を片付ける。互換のチャットに、セッション 1 つだけを出す道が要る。貸すメニューに出るセッションが 1 つだけだった理由も調べる（`server/src/sessions.ts` が読む記録の中身を確かめる）。
4. その次のモック（木の組み替え、xterm.js と CodeMirror 6 の葉、アプリの差し替え、葉を休ませたときのメモリ）。

## まだ決めていないこと

- セッションを durun-os のサーバーにつなぐ方法。プラグインの `.mcp.json` に足すと、全セッションのツールが増える（`pane` 1 つで済むようにはした）。Windows では headersHelper の `$PPID` が claude の PID にならないので、呼び手の決め方も要る。durun-dashboard は Windows では接続元のポートからプロセスを引いている（`durun-dashboard/server/callerPid.ts` と `platform.connectionOwner`）。先行事例として読む。
- MCP の入口にもトークンを付けるか（`headersHelper`）。
- Electron のメモリ（460〜630MB）を許容するか。
- 先行事例のうち、出典に当たって確かめていないもの（GitHub の MCP サーバーがツールを method の引数でまとめたこと、設計書の「アプリをまたぐ仕組み」「WASM」の節は手元の知識で書いた。VS Code の統合ブラウザの一般提供の時期も未確認）。

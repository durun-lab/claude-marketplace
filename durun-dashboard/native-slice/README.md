# native-slice

ネイティブ版の縦切り（2 つ目のモック）。「人間がペインをセッションに貸し、エージェントが操作し、再起動しても戻る」を 1 本通す。設計は `../docs/native/design.md` の「モック」の節。

## 起動

```
cd durun-dashboard/native-slice
pnpm install
pnpm start      # いま動いているダッシュボード（7337）につなぐ。チャットとセッションの一覧は本物、貸し出しはサーバーが対応するまで使えない
pnpm sandbox    # このブランチのサーバーを 7338 で切り離して立て、そこへつなぐ。貸し出しまで通る
pnpm agent      # sandbox の間に別のターミナルで。セッションの代わりに MCP から pane_* を呼ぶ
pnpm check / pnpm test
```

`pnpm sandbox` は `CLAUDE_CONFIG_DIR` と `DURUN_DASHBOARD_DATA_DIR` を一時ディレクトリに分ける。本物のセッション、状態、`~/.claude/agents` のワークフローには触らない。

## 触ってほしいこと

1. 枠をドラッグ、右下で大きさ、仕切りで比率を変え、閉じて開き直す（スタート）。再起動しても同じ配置、同じ URL、同じセッション、同じメモで開く。
2. ブラウザの「セッションに貸す ▾」。メニューがペインに重なる間は、ペインが画像に替わる（少し色が褪せる）。
3. `SLICE_AUTOLEND=sandbox-agent:5 pnpm sandbox` で起動し（`sandbox-agent` に 5 分貸した状態で開く）、`pnpm agent` を動かす。黄色の帯に「読んでいます」「クリックしています」が出て、期限が来るか「返してもらう」で使えなくなる。
4. 右下のトレイに、サーバーの状態、起動時間、枠の切り替えの時間、メモリ。

## 試すための環境変数

| 変数 | 働き |
|---|---|
| `SLICE_USER_DATA` | 保存先（既定は Electron の userData） |
| `SLICE_AUTOLEND=id:分` | 起動時に最初のペインを貸す |
| `SLICE_HIDE=minimize\|freeze` | 窓を最小化するか、ペインを画像に替えて、隠れた間の操作を試す |
| `SLICE_EVAL` | シェルの中でスクリプトを動かす（クリックの代わり） |
| `SLICE_SHOT=path` / `SLICE_QUIT_AFTER_SHOT=1` | 起動 4 秒後に画面を撮る / 撮ったら終える |

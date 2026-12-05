# durun-os

人間とエージェントが同じ作業場を使うデスクトップ環境。いまは 2 つ目のモック（全層を通した試作）の段階で、「人間がブラウザペインをセッションに貸し、エージェントが操作し、再起動しても戻る」が動く。設計は `docs/design.md`。

## 起動

```
cd durun-os
pnpm install
pnpm start      # サーバー（7340）とホストを起動する
pnpm sandbox    # データと CLAUDE_CONFIG_DIR を一時ディレクトリに分けて起動する（7341）
pnpm agent      # sandbox の間に別のターミナルで。セッションの代わりに MCP から durun-os browser の命令を呼ぶ
pnpm check / pnpm test
```

セッションのチャットの葉は、いま動いているダッシュボード（7337）の画面を包んで出す。

## 触ってほしいこと

1. 枠をドラッグ、右下で大きさ、仕切りで比率を変え、閉じて開き直す（スタート）。再起動しても同じ配置、同じ URL、同じセッション、同じメモで開く。ペインの上でボタンを離しても、枠が付いてこないこと。
2. ブラウザの「セッションに貸す ▾」。メニューがペインに重なる間は、ペインが画像に替わる（少し色が褪せる）。
3. `DURUN_OS_AUTOLEND=sandbox-agent:5 pnpm sandbox` で起動し（`sandbox-agent` に 5 分貸した状態で開く）、`pnpm agent` を動かす。黄色の帯に「読んでいます」「クリックしています」が出て、期限が来るか「返してもらう」で使えなくなる。
4. 右下のトレイに、サーバーの状態、起動時間、枠の切り替えの時間、メモリ。

## 試すための環境変数

| 変数 | 働き |
|---|---|
| `DURUN_OS_PORT` / `DURUN_OS_DATA_DIR` | サーバーのポート（既定 7340）とデータの置き場所（既定 `~/.durun-os`） |
| `DURUN_OS_USER_DATA` | ホストの保存先（既定は Electron の userData） |
| `DURUN_OS_AUTOLEND=id:分` | 起動時に最初のペインを貸す |
| `DURUN_OS_HIDE=minimize\|freeze` | 窓を最小化するか、ペインを画像に替えて、隠れた間の操作を試す |
| `DURUN_OS_EVAL` | シェルの中でスクリプトを動かす（クリックの代わり） |
| `DURUN_OS_SHOT=path` / `DURUN_OS_QUIT_AFTER_SHOT=1` | 起動 4 秒後に画面を撮る / 撮ったら終える |

# durun-os

人間とエージェントが同じ作業場を使うデスクトップ環境。設計は `docs/design.md`、引き継ぎは `docs/handoff.md`。

## どこを読むか

作業に要るところだけを読む。ほかを読むのは止めないが、まず次の範囲で足りるかを確かめる。

| 作業 | 読むところ |
|---|---|
| アプリを作る・直す | `apps/<id>/` とその CLAUDE.md、`sdk/src/index.ts` |
| 部品を足す | `ui/`、`sdk/src/index.ts` |
| 枠・タスクバー・並べ方 | `shell/`、`system/` |
| Electron の窓・ペイン・保存 | `hosts/electron/`、`system/src/types.ts` |
| MCP のツール・サーバー | `server/` |

## 層と依存の向き

ファイルを読むのは自由だが、ソースコードの依存は `pnpm check`（`scripts/check-deps.mjs`）が止める。表を変えるときは、層の向きを変えてよいかを人間に聞く。

- `apps/*` は `@durun-os/sdk` にだけ依存する。システムやホストの中身を import しない。
- `sdk` は型と `defineApp` と部品の入口だけを持つ。
- `system` はレイアウトの木（素の TS）と、アプリの登録・mount・ペインの生かし方を持つ。ホストとの約束は `system/src/types.ts`。
- `shell` は `system` の状態を描くだけ。どのアプリを載せるかは `hosts/*/src/renderer/entry.ts` が決める。
- `server` はほかのパッケージに依存しない。ホストとの約束は `server/src/protocol.ts` で、ホストは型だけを読む。
- `durun-dashboard/` のコードは持ち込まない。必要なものは先行事例として読み、ここで書き直す。

## コマンド

```
pnpm install
pnpm start      # サーバー（7340）とホストを起動する
pnpm sandbox    # データと CLAUDE_CONFIG_DIR を一時ディレクトリに分けて起動する（7341）
pnpm agent      # sandbox の間に、セッションの代わりに MCP から durun-os browser の命令を呼ぶ
pnpm check      # 型検査と依存の向きの検査
pnpm test
```

画面に触れたら、`DURUN_OS_SHOT` で撮って目で確かめる（README の環境変数の表）。

# サーバー

資源の持ち主。MCP の入口（`/mcp`）と、ホストとの道（`/api/host/*`）を持つ。

- 依存してよいのは `claude-link` と、`sdk` の型（`import type`）だけ。ホストとの約束は `src/protocol.ts` に書き、ホストは型だけを import する。
- 会話は読む経路（`conversationsRead.ts`、見るだけの一覧は `conversationsObserved.ts`）と書く経路（`conversationsControl.ts`）に分ける。読む経路は `claude-link` の `transcript` と `platform` だけを import し、claude を起動しない（テストで確かめる）。表は `DURUN_OS_DATA_DIR/conversations.db`（node:sqlite）。
- durun-os の端末のプロセスは `terminals.ts` が持つ（node-pty は `pty.ts` だけが import する。テストは偽物を渡す）。会話ごとの書き手は `writers.ts` の表で決め、書き手を変えるのは `none` を経るときだけ。
- `/api/host/*` は起動ごとのトークン（`DURUN_OS_DATA_DIR/native-token`）で守る。
- MCP のツールは `durun-os` 1 つだけ。命令は「durun-os <範囲> <操作>」の 2 段で、`src/commands.ts` の `Command` を足して登録する。ツールを増やさない（設計書の「命令の決まり」）。
- MCP の呼び手は、durun-os が起動した会話なら URL（`/mcp/<会話の id>`）で決め、起動のたびに渡すトークン（`token.ts`）で本人か確かめる。URL に id が無ければ、headersHelper が付けた `x-claude-pid` を、`CLAUDE_CONFIG_DIR/sessions` の記録と照らして決める。
- Node の型の消去だけで動かすので、enum や引数のプロパティなど、消せない TypeScript の書き方は使わない（`erasableSyntaxOnly`）。

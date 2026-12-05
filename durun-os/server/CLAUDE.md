# サーバー

資源の持ち主。MCP の入口（`/mcp`）と、ホストとの道（`/api/host/*`）を持つ。

- ほかの durun-os のパッケージに依存しない。ホストとの約束は `src/protocol.ts` に書き、ホストは型だけを import する。
- `/api/host/*` は起動ごとのトークン（`DURUN_OS_DATA_DIR/native-token`）で守る。
- MCP のツールは `durun-os` 1 つだけ。命令は「durun-os <範囲> <操作>」の 2 段で、`src/commands.ts` の `Command` を足して登録する。ツールを増やさない（設計書の「命令の決まり」）。
- MCP の呼び手は、headersHelper が付けた `x-claude-pid` を、`CLAUDE_CONFIG_DIR/sessions` の記録と照らして決める。
- Node の型の消去だけで動かすので、enum や引数のプロパティなど、消せない TypeScript の書き方は使わない（`erasableSyntaxOnly`）。

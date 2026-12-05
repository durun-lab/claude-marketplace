# サーバー

資源の持ち主。MCP の入口（`/mcp`）と、ホストとの道（`/api/host/*`）を持つ。

- ほかの durun-os のパッケージに依存しない。ホストとの約束は `src/protocol.ts` に書き、ホストは型だけを import する。
- `/api/host/*` は起動ごとのトークン（`DURUN_OS_DATA_DIR/native-token`）で守る。
- MCP の呼び手は、headersHelper が付けた `x-claude-pid` を、`CLAUDE_CONFIG_DIR/sessions` の記録と照らして決める。
- Node の型の消去だけで動かすので、enum や引数のプロパティなど、消せない TypeScript の書き方は使わない（`erasableSyntaxOnly`）。

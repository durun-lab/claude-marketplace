# Claude Code とつなぐ手段（調査の報告）

根拠の略号: [SDK] https://code.claude.com/docs/en/agent-sdk/typescript 、[SES] .../agent-sdk/sessions 、[CMD] .../agent-sdk/slash-commands 、[CP] .../agent-sdk/file-checkpointing 、[XS] .../cross-session-messaging 、[AV] .../agent-view 、[RC] .../remote-control 、[CH] .../channels 、[CLI] .../cli-reference 、[SESS] .../sessions 、[HK] .../hooks 、[DD] durun-dashboard/server/deliver.ts:587-640, platform.ts:345-355, 481-499

## 手段の一覧
| 手段 | できること | できないこと | Windows・Mac | 環境に残すもの | 根拠 |
|---|---|---|---|---|---|
| Agent SDK `query()`（TS） | 同梱の claude を子プロセスで起動し stream-json でやり取り。ストリーミング入力（`AsyncIterable<SDKUserMessage>`、`streamInput`）。`resume`・`continue`・`forkSession`・`resumeSessionAt`・`sessionId`・`persistSession`。`/compact` `/clear` などは prompt の先頭に書けば実行、`compact_boundary` が返る。`interrupt`、`setModel`、`setPermissionMode`、`rewindFiles`、`supportedCommands`、`getContextUsage`。権限は `canUseTool`。フックはコールバック | 動いている TUI のプロセスには入れない。端末が要るコマンドは不可。会話の rewind の API は無い（`rewindFiles` はファイルだけ。`resumeSessionAt`・`forkSession` で枝分かれ）。SDK で作ったセッションは TUI のピッカーと `--continue` に出ない（ID で `--resume` は可） | 両方 | 既定で `~/.claude/projects` に JSONL。`settingSources` を省くと user/project/local の設定（フック含む）を読む | [SDK][SES][CMD][CP][SESS] |
| SDK のセッション関数 | `listSessions`、`getSessionMessages(id,{limit,offset,includeSystemMessages})`、`getSessionInfo`、`renameSession`、`tagSession`、`forkSession(id,{upToMessageId})`。CLI を起動しない | 差分の購読は無い。速さは不明 | 両方 | rename/tag は書き込む | [SDK][SES] |
| CLI `-p --input-format stream-json --output-format stream-json` | SDK と同じ経路。`--replay-user-messages`、`--include-hook-events`、`--resume`、`--fork-session`、`--session-id`、`--settings`、`--plugin-dir`、`--mcp-config`、`--strict-mcp-config`、`--setting-sources`、`--bare` | TUI ではない。同じセッションを TUI と同時に resume すると 1 つの transcript に両方が書き、片方が欠けることがある | 両方 | フラグはその実行だけ。resume のたびに渡し直す | [CLI][SESS] |
| 受信ソケット（cross-session messaging） | 各セッションの受信口（Mac は Unix ソケット、Windows は名前付きパイプ）。1 行 JSON `{"type":"user",...}`。作業中ならツールの合間、入力待ちなら新しいターン。場所は `/status` の Peer address か `CLAUDE_CODE_MESSAGING_SOCKET`。`-p` も開く（`--bare` は開かない） | 別セッションからの発言として包まれ、ユーザーの発言ではない。権限の承認にならず、スラッシュコマンドも動かない。bypass だと保留。1 通約 100 万字 | Mac は認証任意。Windows は 1 行目に auth 必須。文書のトークンは `CLAUDE_CODE_MESSAGING_TOKEN`（自分の子プロセスだけ）。ダッシュボードは `~/.claude/sessions/<pid>.<hash>.key` の peerToken を読む（文書に無い） | 無し（`crossSessionInbound` は `--settings` で渡せる） | [XS][DD] |
| `claude --bg` と supervisor | 裏で動かし attach・stop・respawn・rm。状態は `claude agents --json`（id、sessionId、state、status、waitingFor、pid）。agent view の peek の返信は人間の発言として届き、スラッシュコマンドと `!` も動く | 外部から返信する公式コマンドは無い。ダッシュボードは制御ソケットへ `{proto:1,op:"reply",short,text,auth}`（`~/.claude/daemon/control.key`、文書に無い）。権限の確認は attach しないと答えられない | Win: `\\.\pipe\cc-daemon-<pipe.key>-control`、Mac: `/tmp/cc-daemon-<uid>/<hash8>/control.sock`（文書に無い） | `~/.claude/daemon/`、`jobs/<id>/`。`CLAUDE_CONFIG_DIR` を分けると supervisor も別 | [AV][DD] |
| Remote Control | 動いている対話セッションを claude.ai から操作。発言、`/compact`、`/clear`、`/model` | 外部プログラム向け API は無い。Anthropic のサーバー経由。API キー構成では不可 | 両方 | `remoteControlAtStartup` | [RC] |
| Channels | `--channels` の MCP サーバーが動いている対話セッションへイベントを押し込む。権限の確認の中継も | research preview。自作は `--dangerously-load-development-channels`。起動時にフラグが要る。`<channel>` イベントでユーザーの発言ではない | 両方 | プラグイン | [CH] |
| JSONL を直接読む | 履歴、compact、枝分かれを全部読める | 文書は「形式は内部のもので版ごとに変わる」と明言 | 両方 | 無し | [SESS] |

## 履歴の形と読み方
- 場所: `~/.claude/projects/<cwd の英数字以外を - に>/<sessionId>.jsonl`。200 字超はハッシュ。`CLAUDE_CONFIG_DIR`・`CLAUDE_CODE_PROJECT_DIR_NAME` で変わる。保持は既定 30 日（`cleanupPeriodDays`）。
- 実物（2.1.3xx、314MB・27,319 行）で確かめた形:
  - 会話の行（user/assistant/attachment/system）: `uuid`、`parentUuid`、`isSidechain`、`sessionId`、`timestamp`、`cwd`、`gitBranch`、`version`、`entrypoint`、`sessionKind`、`promptId`。assistant は `message`、`requestId`、`apiBlockIndex`。
  - compact: `type:"system", subtype:"compact_boundary"` は `parentUuid:null`、`logicalParentUuid` で前の枝。`compactMetadata`（trigger、preTokens、postTokens、preservedSegment…）。要約の行は `isCompactSummary:true`。
  - 枝分かれ: 子を 2 つ以上持つ親が 165 個。最新の枝は葉からたどる。葉の印は `type:"last-prompt"` の `leafUuid`（何度も追記される）。
  - メタデータの行（uuid なし）: `ai-title`、`agent-name`、`permission-mode`、`mode`、`queue-operation`、`file-history-snapshot`、`file-history-delta`。
  - サブエージェント: 別ファイル `<sessionId>/subagents/agent-<id>.jsonl`（全行 `isSidechain:true`、`agentId`）。`.meta.json` に agentType など。
  - `/branch`・`--fork-session`・`/clear` は新しい sessionId の別ファイル。
- `~/.claude/sessions/<pid>.json`: `pid`、`sessionId`、`cwd`、`startedAt`、`procStart`、`version`、`kind`、`entrypoint`、`status`、`statusUpdatedAt`、`messagingSocketPath`、`peerProtocol`、`name`、`jobId` など（文書に無い）。
- 速さ（実測、314MB）: 末尾 2MB を読んで最後の `last-prompt` を取るのに 0.06 秒。全体の走査は 1.7 秒。
- フックの `transcript_path` が追記先。ただし「書き込みが遅れることがある」[HK]。

## フックと失敗の検知
- 種類（34）: SessionStart（source = startup/resume/clear/compact/fork）、SessionEnd（reason = clear/resume/logout/prompt_input_exit/other、既定 1.5 秒）、UserPromptSubmit、Stop（stop_hook_active、last_assistant_message、background_tasks）、StopFailure（rate_limit/authentication_failed/server_error/…）、PreCompact/PostCompact（compact_summary）、PreToolUse、PostToolUse、PostToolUseFailure、PermissionRequest、PermissionDenied、Notification（permission_prompt、idle_prompt、agent_needs_input…）、SubagentStart/Stop、ConfigChange、CwdChanged、FileChanged、Worktree 系、Task 系、Pre/PostModelSwitch、ほか。
- 共通の入力: session_id、prompt_id、transcript_path、cwd、permission_mode、hook_event_name、agent_id/agent_type。
- 型: command、http（POST）、mcp_tool、prompt、agent。http なら durun-os が待ち受けるだけ。
- 置き場所: settings.json（書き換え）、プラグインの hooks.json（plugins と `enabledPlugins` に残る。`--plugin-dir` ならそのセッションだけ）、`--settings`（残らない、resume のたびに渡し直す）、SDK の `hooks`（残らない、SDK が起動したものだけ）。同じハンドラーが複数あれば 1 回。`disableAllHooks`・`allowManagedHooksOnly` で止められる。
- 失敗: 終了コード 0 成功、2 ブロック、ほかは非ブロッキングのエラーで続行。既定タイムアウト 600 秒。`onFailure:"block"`（2.1.295+）。SDK のコールバックの例外は警告メッセージ。
- 外から検知する手がかり: デバッグログ（`--debug-file`、2.1.296+ は `Hooks: <event>...` の行）、stream-json の `hook_started`・`hook_response`（`--include-hook-events`。Notification、SessionEnd、Pre/PostCompact は hook_started を出さない）、`/hooks`（対話だけ）。推測: SessionStart の心拍が来ないことを欠落として扱う。

## 環境に残すもの
- `--settings`、`--plugin-dir`、`--mcp-config`、`--setting-sources`: そのプロセスだけ。resume で渡し直しが要る。
- SDK: `settingSources: []`、`settings`、`plugins`、`mcpServers`、`hooks`、`env`。それでも managed、`~/.claude.json`、自動メモリ、claude.ai コネクタは読まれる。
- `CLAUDE_CONFIG_DIR`: 履歴・supervisor・認証まで分かれ、いつものセッションと別の世界になる。
- この PC の `~/.claude` にはダッシュボードが残したもの（`settings.json.bak-durun-dashboard`、`gclaude-*`）がある。

## 先行事例
- Zed（ACP）: `@agentclientprotocol/claude-agent-acp` が Agent SDK を ACP に変換、Zed が画面を受け持つ。
- VS Code 拡張: 専用の CLI を同梱。履歴・settings・プラグインを CLI と共有し `claude --resume` で相互に続けられる。Rewind / Fork のボタン。Remote Control の文書は、拡張のセッションを「Agent SDK 上のアプリ」と同じ扱いで並べる。
- opcode（旧 Claudia）: `~/.claude/projects` を一覧して再開。チェックポイントは自前。
- durun-dashboard: 状態で手段を使い分け（止まっていれば `--bg --resume`、作業中の bg には supervisor の reply、端末には受信ソケット、巻き戻しは `-p --resume-session-at`）。

## 分からないこと
- 動いている対話の TUI（bg でないもの）に、ユーザーの発言として外から入れる公式の手段。
- supervisor の reply、`.key` の peerToken、`pipe.key` が今後も保たれるか。
- SDK の `getSessionMessages` が 300MB 級で速いか、枝分かれと compact をどう返すか。
- 会話の rewind（Esc Esc）をプログラムから呼ぶ API。`resumeSessionAt`・`forkSession(upToMessageId)` で代わりになるかは推測。
- Mac での実測はしていない。

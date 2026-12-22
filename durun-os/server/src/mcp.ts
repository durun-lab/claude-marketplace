// MCP（Streamable HTTP）の入口。ツールは durun-os 1 つで、命令は commands.ts の決まりで呼び分ける。応答はどれも 1 回の JSON で返す。
import type { ServerResponse } from 'node:http';
import type { LaunchOptions } from '@durun-os/claude-link/driver';
import { type Caller, type Command, createRegistry, DURUN_OS_TOOL, text } from './commands.ts';
import { NOTE_INSTRUCTIONS } from './contextNotes.ts';
import { CONVERSATION_TOKEN_HEADER } from './protocol.ts';
import type { ConversationTokens } from './token.ts';

const FALLBACK_PROTOCOL = '2025-06-18';
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INSTRUCTIONS = 'durun-os は、人間とエージェントが使うデスクトップ環境です。durun-os ツールの command に「<範囲> <操作>」を書いて呼びます。何ができるかは command: "help" で読んでください。durun-os browser の命令は、人間がブラウザペインをこのセッションに貸している間だけ使えます。アプリの命令は、そのアプリの窓が開いていて起きている間だけ効きます。人間に見せたい資料は durun-os context open で開いてください。まとまった実装を終えたらコミットし、durun-os review request で人間に差分のレビューを頼んでください。コンテキストの資料の本文は durun-os context read-doc で読めます。フォルダやページなど、アプリの窓を開くときは durun-os os open を使ってください。仕事を別の会話に任せるときは durun-os context start、同じコンテキストの会話へ伝えるときは durun-os context tell を使ってください。';

/** MCP の道。durun-os が起動した会話は、この後ろに会話の id を付けた URL を受け取る。 */
export const MCP_PATH = '/mcp';

/** 持つセッションに渡す MCP の URL。呼び手はこの URL の会話の id で決まり、id が本人のものかはヘッダーのトークンで確かめる。 */
export const mcpUrl = (port: number, conversation: string): string => `http://127.0.0.1:${port}${MCP_PATH}/${encodeURIComponent(conversation)}`;

/** 持つセッションを起動するときに渡す MCP。durun-os のツールは OS 自身のものなので、確認なしで使わせる。 */
export const mcpLaunch =
  (port: number, tokens: Pick<ConversationTokens, 'issue'>) =>
  (conversation: string): Required<Pick<LaunchOptions, 'mcpServers' | 'allowedTools'>> => ({
    mcpServers: { 'durun-os': { type: 'http', url: mcpUrl(port, conversation), headers: { [CONVERSATION_TOKEN_HEADER]: tokens.issue(conversation) } } },
    allowedTools: [`mcp__durun-os__${DURUN_OS_TOOL.name}`],
  });

/** MCP の道なら、URL に入った会話の id（無ければ空文字）を返す。MCP の道でなければ undefined。 */
export const conversationInPath = (path: string): string | undefined => {
  if (path === MCP_PATH) return '';
  if (!path.startsWith(`${MCP_PATH}/`)) return undefined;
  const rest = path.slice(MCP_PATH.length + 1);
  return rest && !rest.includes('/') ? decodeURIComponent(rest) : undefined;
};

type RpcId = string | number | null;
type RpcMessage = { id?: RpcId; method?: string; params?: Record<string, unknown> };

const send = (res: ServerResponse, body: object): void => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', ...body }));
};

/** 命令の表は呼ぶたびに source から読む（アプリの命令はホストがつないでいる間だけあるため）。 */
export const createMcp = (source: () => Command[]) => {
  const registry = createRegistry(source);
  /** caller は呼び手。決められなければ undefined で、ツールの呼び出しだけを断る。 */
  return async (res: ServerResponse, body: unknown, caller: Caller | undefined): Promise<void> => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, { id: null, error: { code: INVALID_REQUEST, message: 'Invalid request' } });
    const msg = body as RpcMessage;
    if (msg.id === undefined) return void res.writeHead(202).end();
    switch (msg.method) {
      case 'initialize': {
        const protocolVersion = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : FALLBACK_PROTOCOL;
        return send(res, { id: msg.id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'durun-os', version: '0.0.0' }, instructions: caller?.conversation ? `${INSTRUCTIONS}${NOTE_INSTRUCTIONS}` : INSTRUCTIONS } });
      }
      case 'ping':
        return send(res, { id: msg.id, result: {} });
      case 'tools/list':
        return send(res, { id: msg.id, result: { tools: [DURUN_OS_TOOL] } });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments ?? {}) as { command?: unknown; args?: unknown };
        if (name !== DURUN_OS_TOOL.name) return send(res, { id: msg.id, result: text(`知らないツールです: ${name}`, true) });
        if (!caller) return send(res, { id: msg.id, result: text('呼び出し元のセッションを特定できません。', true) });
        const commandArgs = args.args && typeof args.args === 'object' ? (args.args as Record<string, unknown>) : {};
        return send(res, { id: msg.id, result: await registry.run(caller, String(args.command ?? ''), commandArgs) });
      }
      default:
        return send(res, { id: msg.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${String(msg.method)}` } });
    }
  };
};

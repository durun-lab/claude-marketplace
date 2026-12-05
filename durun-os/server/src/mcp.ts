// MCP（Streamable HTTP）の入口。応答はどれも 1 回の JSON で返す。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { callPaneTool, PANE_TOOLS, type ToolResult } from './panes.ts';

const FALLBACK_PROTOCOL = '2025-06-18';
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INSTRUCTIONS = 'durun-os は、人間が使うデスクトップ環境です。pane_ で始まるツールは、人間がブラウザペインをこのセッションに貸している間だけ使えます。最初に pane_snapshot で読み、返った ref を pane_click と pane_type に渡してください。';

type RpcId = string | number | null;
type RpcMessage = { id?: RpcId; method?: string; params?: Record<string, unknown> };

const send = (res: ServerResponse, body: object): void => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', ...body }));
};

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

/** 呼び手のセッションを決める。決められなければ undefined。 */
export type SessionOf = (req: IncomingMessage) => string | undefined;

export const handleMcp = async (req: IncomingMessage, res: ServerResponse, body: unknown, sessionOf: SessionOf): Promise<void> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, { id: null, error: { code: INVALID_REQUEST, message: 'Invalid request' } });
  const msg = body as RpcMessage;
  if (msg.id === undefined) return void res.writeHead(202).end();
  switch (msg.method) {
    case 'initialize': {
      const protocolVersion = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : FALLBACK_PROTOCOL;
      return send(res, { id: msg.id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'durun-os', version: '0.0.0' }, instructions: INSTRUCTIONS } });
    }
    case 'ping':
      return send(res, { id: msg.id, result: {} });
    case 'tools/list':
      return send(res, { id: msg.id, result: { tools: PANE_TOOLS } });
    case 'tools/call': {
      const sessionId = sessionOf(req);
      const name = String(msg.params?.name ?? '');
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!sessionId) return send(res, { id: msg.id, result: text('呼び出し元のセッションを特定できません。', true) });
      return send(res, { id: msg.id, result: await callPaneTool(name, sessionId, args) });
    }
    default:
      return send(res, { id: msg.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${String(msg.method)}` } });
  }
};

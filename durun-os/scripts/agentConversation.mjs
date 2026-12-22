// 会話の代わりに、durun-os が起動した会話と同じ道（MCP の URL に会話の id）で命令を呼ぶ道具。claude は起動しない。
// 別のポートとデータで試すときは DURUN_OS_PORT と DURUN_OS_DATA_DIR を渡す。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SANDBOX, SANDBOX_PORT } from './dev.mjs';

const PORT = process.env.DURUN_OS_PORT ?? SANDBOX_PORT;
const DATA = process.env.DURUN_OS_DATA_DIR ?? join(SANDBOX, 'data');
const BASE = `http://127.0.0.1:${PORT}`;
const token = readFileSync(join(DATA, 'native-token'), 'utf8').trim();

const api = async (method, path, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'x-durun-token': token, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${value.error ?? res.status}`);
  return value;
};

// 本文の無い会話は起動しないので、会話の表とコンテキストだけができる。
export const conversation = process.argv[2] ?? (await api('POST', '/api/host/conversations', { cwd: process.cwd() })).id;
console.log(`会話 ${conversation}`);

// 会話のプロセスだけが持つトークンを、サーバーのトークンで守られた口から受け取る。
const { token: conversationToken } = await api('POST', '/api/host/mcp-token', { conversation });

let rpc = 0;
const call = async (method, params) => {
  const res = await fetch(`${BASE}/mcp/${encodeURIComponent(conversation)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-durun-conversation-token': conversationToken },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};

/** 命令を 1 つ呼び、答えを標準出力に出して返す。refused は、断られるのが正しい呼び出し。 */
export const os = async (command, args = {}, { refused = false } = {}) => {
  const r = await call('tools/call', { name: 'durun-os', arguments: { command, args } });
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  console.log(`\n── ${command} ${JSON.stringify(args)}${r.isError ? ' エラー' : ''}\n${text}`);
  if ((r.isError === true) !== refused) process.exitCode = 1;
  return text;
};

await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'durun-os-agent', version: '0' } });

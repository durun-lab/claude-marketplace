// 会話の代わりに、durun-os が起動した会話と同じ道（MCP の URL に会話の id）で durun-os context の命令を呼ぶ。claude は起動しない。
// 使い方: pnpm sandbox の間に `pnpm agent:context [会話の id]`。id を省くと、起動しない会話を 1 つ始めて使う。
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
const conversation = process.argv[2] ?? (await api('POST', '/api/host/conversations', { cwd: process.cwd() })).id;
console.log(`会話 ${conversation}`);

let rpc = 0;
const call = async (method, params) => {
  const res = await fetch(`${BASE}/mcp/${encodeURIComponent(conversation)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};

const os = async (command, args = {}) => {
  const r = await call('tools/call', { name: 'durun-os', arguments: { command, args } });
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  console.log(`\n── ${command} ${JSON.stringify(args)}${r.isError ? ' エラー' : ''}\n${text}`);
  if (r.isError) process.exitCode = 1;
  return text;
};

await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'durun-os-agent-context', version: '0' } });
await os('context help');
await os('context show');
await os('context list');
// id を渡した会話に発言があれば、直近の分が出る。
await os('context history', { limit: 10 });
await os('context open', { title: '確かめの資料', body: '# 確かめの資料\n\n会話が durun-os context open で渡した本文です。\n- 葉が会話の隣に開く\n- アプリ「コンテキスト」の「資料」に載る\n- サーバーを起こし直しても残る' });
const [first] = JSON.parse(await os('context set-tasks', { tasks: [{ title: '確かめのタスク' }] }));
await os('context set-tasks', { tasks: [{ title: '子のタスク', parent: first.id, state: 'completed' }] });
await os('context claim-task', { task: first.id });
await os('context note', { text: '確かめのメモ' });
await os('context note', { text: '確かめの決めたこと', kind: 'decision' });
await os('context show');

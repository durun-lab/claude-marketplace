// セッションの代わりに、サンドボックスのサーバーの MCP から pane_* を呼ぶ。本物のセッションと同じ道（MCP → サーバー → メイン → debugger）を通る。
// 使い方: DURUN_OS_AUTOLEND=sandbox-agent:5 pnpm sandbox で起動してから `pnpm agent [URL]`。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SANDBOX, SANDBOX_PORT as PORT } from './dev.mjs';

const SESSION = 'sandbox-agent';
const url = process.argv[2] ?? 'https://en.wikipedia.org/wiki/Special:Random';
const out = join(SANDBOX, 'agent');
mkdirSync(out, { recursive: true });

// サーバーは、呼び手のプロセスの PID を Claude Code のセッションの記録と照らしてセッションを決めるので、同じ形の記録を置く。
const sessionFile = join(SANDBOX, 'claude', 'sessions', `${SESSION}.json`);
mkdirSync(join(SANDBOX, 'claude', 'sessions'), { recursive: true });
writeFileSync(sessionFile, JSON.stringify({ sessionId: SESSION, pid: process.pid, cwd: process.cwd(), status: 'busy', updatedAt: Date.now() }));

let rpc = 0;
const call = async (method, params) => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-claude-pid': String(process.pid) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};

const tool = async (name, args = {}) => {
  const started = performance.now();
  const r = await call('tools/call', { name, arguments: args });
  const ms = Math.round(performance.now() - started);
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const image = r.content.find((c) => c.type === 'image');
  console.log(`\n── ${name} ${JSON.stringify(args)}（${ms}ms）${r.isError ? ' エラー' : ''}`);
  console.log(text.length > 1500 ? `${text.slice(0, 1500)}\n…` : text);
  if (image) {
    const file = join(out, `${name}-${rpc}.png`);
    writeFileSync(file, Buffer.from(image.data, 'base64'));
    console.log(`画像: ${file}`);
  }
  return { text, isError: r.isError };
};

const os = (command, args = {}) => tool('durun-os', { command, args });
const browser = (verb, args = {}) => os(`browser ${verb}`, args);

try {
  await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'durun-os-agent', version: '0' } });
  const { tools } = await call('tools/list', {});
  console.log('ツール:', tools.map((t) => t.name).join(', '));
  await os('help');
  await os('browser help');
  const first = await browser('snapshot');
  if (first.isError) process.exit(1);
  await browser('navigate', { url });
  const snap = await browser('snapshot');
  const link = /- link "[^"]+" \[ref=(e\d+)\]/.exec(snap.text.split('\n').slice(20).join('\n'));
  if (link) await browser('click', { ref: link[1] });
  const search = /- (?:searchbox|textbox|combobox) "[^"]*" \[ref=(e\d+)\]/.exec((await browser('snapshot')).text);
  if (search) await browser('type', { ref: search[1], text: 'Electron', submit: true });
  await browser('scroll', { dy: 400 });
  await browser('screenshot');
} finally {
  rmSync(sessionFile, { force: true });
}

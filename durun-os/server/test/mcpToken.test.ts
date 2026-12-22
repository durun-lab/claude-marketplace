import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HEADER = 'x-durun-conversation-token';

const freePort = async (): Promise<number> => {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address() as AddressInfo;
  s.close();
  await once(s, 'close');
  return port;
};

/** 本物のサーバーを、空いているポートと一時ディレクトリで動かす。発言を送らないので claude は起動しない。 */
const serve = async (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-token-'));
  const port = await freePort();
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const proc = spawn(process.execPath, [main], { env: { ...process.env, DURUN_OS_PORT: String(port), DURUN_OS_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'claude') }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    const gone = once(proc, 'exit');
    if (proc.kill()) await gone;
  });
  await once(proc.stdout, 'data');
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const native = { 'x-durun-token': readFileSync(join(dir, 'data', 'native-token'), 'utf8') };
  const start = async (): Promise<string> => ((await (await post('/api/host/conversations', { cwd: dir }, native)).json()) as { id: string }).id;
  const tokenOf = async (conversation: string): Promise<string> => ((await (await post('/api/host/mcp-token', { conversation }, native)).json()) as { token: string }).token;
  const note = (path: string, headers?: Record<string, string>) => post(path, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'durun-os', arguments: { command: 'context note', args: { text: 'メモ' } } } }, headers);
  return { post, native, start, tokenOf, note };
};

test('MCP の URL の会話の id を差し替えても、その会話のトークンが無ければ 401 で断る', async (t) => {
  const s = await serve(t);
  const [mine, other] = [await s.start(), await s.start()];
  const token = await s.tokenOf(mine);
  assert.equal((await s.note(`/mcp/${other}`)).status, 401);
  for (const given of ['', 'x', token]) assert.equal((await s.note(`/mcp/${other}`, { [HEADER]: given })).status, 401);
  assert.equal((await s.note('/mcp/none', { [HEADER]: token })).status, 401);
  const ok = await s.note(`/mcp/${mine}`, { [HEADER]: token });
  assert.equal(ok.status, 200);
  assert.notEqual(((await ok.json()) as { result: { isError?: boolean } }).result.isError, true);
  // もう 1 度受け取っても同じトークンで、動いている呼び手を締め出さない。
  assert.equal(await s.tokenOf(mine), token);
});

test('トークンを渡す口はサーバーのトークンで守り、無い会話には渡さない。id の無い /mcp はトークンなしで答える', async (t) => {
  const s = await serve(t);
  const id = await s.start();
  assert.equal((await s.post('/api/host/mcp-token', { conversation: id })).status, 401);
  assert.equal((await s.post('/api/host/mcp-token', { conversation: 'none' }, s.native)).status, 404);
  const r = (await (await s.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as { result: { tools: unknown[] } };
  assert.equal(r.result.tools.length, 1);
  const call = (await (await s.note('/mcp')).json()) as { result: { isError?: boolean } };
  assert.equal(call.result.isError, true, '呼び手の分からない呼び出しは、命令を動かさない');
});

// 本物の claude で縦の 1 本を通しで確かめる。人間が走らせる（認証は利用者のいつものログインを使う）。
// サーバーを別のポートとデータで起こし、持つセッションを始めて発言を 1 つ送り、書き途中が流れるのを見て、
// サーバーを起こし直しても履歴が出ることを確かめる。会話ログは CLAUDE_CONFIG_DIR（既定は ~/.claude）の projects に残る。
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.DURUN_OS_PORT ?? '7362';
const BASE = `http://127.0.0.1:${PORT}`;
const WORK = mkdtempSync(join(tmpdir(), 'durun-os-session-check-'));
const DATA = join(WORK, 'data');
const PROMPT = process.argv[2] ?? '1 から 5 までの数を、1 行に 1 つずつ書いてください。ツールは使わないでください。';
const TURN_TIMEOUT_MS = 180_000;
const env = { ...process.env, DURUN_OS_PORT: PORT, DURUN_OS_DATA_DIR: DATA };

const startServer = () =>
  new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', (b) => String(b).includes('durun-os server:') && resolve(p));
    p.on('exit', (code) => reject(new Error(`サーバーが終わりました（${code}）`)));
  });

const api = (token) => async (method, path, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'x-durun-token': token, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await res.json();
  if (!res.ok) throw new Error(`${path}: ${value.error ?? res.status}`);
  return value;
};

/** バスの SSE を読み、届いた BusMessage を on に渡す。 */
const listen = async (token, on, signal) => {
  const res = await fetch(`${BASE}/api/host/bus`, { headers: { 'x-durun-token': token }, signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ done: true }));
    if (done) return;
    buf += value;
    const chunks = buf.split('\n\n');
    buf = chunks.pop() ?? '';
    for (const c of chunks) if (c.startsWith('data: ')) on(JSON.parse(c.slice(6)));
  }
};

const textOf = (item) => item.parts.map((p) => p.text ?? `[${p.name ?? p.label ?? p.type}]`).join('');

const firstRun = async () => {
  const server = await startServer();
  const token = readFileSync(join(DATA, 'native-token'), 'utf8').trim();
  const call = api(token);
  const c = await call('POST', '/api/host/conversations', { cwd: WORK });
  console.log(`会話 ${c.id}（claude の id ${c.claudeSessionId}）を ${WORK} で始めた`);
  // 先に履歴の資源を開いておく。開いていない会話の差分は流れない。
  await call('GET', `/api/host/resources/${encodeURIComponent(`conversation/${c.id}`)}`);
  const abort = new AbortController();
  let drafts = 0;
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ターンが終わりませんでした')), TURN_TIMEOUT_MS);
    let worked = false;
    void listen(token, (m) => {
      if (m.kind !== 'delta') return;
      if (m.resource === `conversation/${c.id}`) {
        for (const i of [...(m.patch.append ?? []), ...(m.patch.update ?? [])]) {
          if (i.draft) drafts++;
          process.stdout.write(`  ${i.draft ? '書き途中' : '確定　　'} ${i.kind}: ${textOf(i).replace(/\n/g, ' / ').slice(0, 80)}\n`);
        }
      }
      const now = m.resource === 'conversations' && m.patch.upsert.find((x) => x.id === c.id);
      if (!now) return;
      console.log(`  状態: ${now.state}${now.reason ? `（${now.reason}）` : ''}`);
      if (now.state === 'working') worked = true;
      if (now.state === 'failed') {
        clearTimeout(timer);
        reject(new Error(now.reason));
      }
      if (worked && now.state === 'idle') {
        clearTimeout(timer);
        resolve();
      }
    }, abort.signal);
  });
  const d = await call('POST', `/api/host/conversations/${c.id}/send`, { clientId: `check-${Date.now()}`, text: PROMPT });
  console.log(`送った: ${d.state}（uuid ${d.item}）`);
  try {
    await done;
  } finally {
    abort.abort();
    server.kill();
  }
  return { c, drafts };
};

const secondRun = async (id) => {
  const server = await startServer();
  try {
    const call = api(readFileSync(join(DATA, 'native-token'), 'utf8').trim());
    const page = await call('GET', `/api/host/conversations/${id}/history`);
    return page.items;
  } finally {
    server.kill();
  }
};

try {
  const { c, drafts } = await firstRun();
  const items = await secondRun(c.id);
  console.log(`起こし直した後の履歴: ${items.map((i) => i.kind).join(', ')}`);
  const ok = drafts > 0 && items.some((i) => i.kind === 'user') && items.some((i) => i.kind === 'assistant');
  console.log(ok ? `通った（書き途中 ${drafts} 回）` : `通らなかった（書き途中 ${drafts} 回、履歴 ${items.length} 件）`);
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.log(`通らなかった: ${e.message}`);
  process.exitCode = 1;
}

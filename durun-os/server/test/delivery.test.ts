import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, Delivery } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage } from '../src/protocol.ts';

const fakeDriver = () => {
  const launches: { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l = { opts, sent: [] as OutgoingMessage[], emit: on };
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  return { driver, launches };
};

const setup = (dir = mkdtempSync(join(tmpdir(), 'deliv-')), holdReason?: (id: string) => string | undefined) => {
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void got.push(m));
  const fake = fakeDriver();
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver: fake.driver, platform, titleOf: async () => undefined, observed: { sessions: async () => [], records: () => [] }, ...(holdReason ? { holdReason } : {}) });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const start = async () => (await call('POST', '/api/host/conversations', { cwd: dir })).body as Conversation;
  const send = async (id: string, clientId: string, text = 'やあ') => (await call('POST', `/api/host/conversations/${id}/send`, { clientId, text })).body as Delivery;
  /** 保存された送信の状態を、画面が読むのと同じ資源から読む。 */
  const stored = async (id: string) => {
    await service.prepareResource(`deliveries/${id}`);
    return (bus.snapshot(`deliveries/${id}`)?.value as Delivery[]).map((d) => d.state);
  };
  return { dir, claude, bus, got, service, call, start, send, stored, ...fake };
};

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Claude Code が書く会話ログの代わり。uuid を持つ行だけを置く。 */
const writeLog = (s: { dir: string; claude: string }, c: Conversation, uuids: string[]): void => {
  const logDir = join(s.claude, 'projects', projectDirName(s.dir));
  mkdirSync(logDir, { recursive: true });
  const lines = uuids.map((u, i) => ({ type: 'user', uuid: u, parentUuid: i ? uuids[i - 1] : null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: 'x' } }));
  writeFileSync(join(logDir, `${c.claudeSessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
};

const deliveryStates = (got: BusMessage[], id: string): string[] =>
  got.flatMap((m) => (m.kind === 'delta' && m.resource === `deliveries/${id}` ? (m.patch as { upsert: Delivery[] }).upsert.map((d) => d.state) : []));

test('送信は queued から writing、ストリームで accepted、会話ログで recorded に進み、そのたびに流れる', async () => {
  const s = setup();
  const c = await s.start();
  const d = await s.send(c.id, 'k1');
  assert.equal(d.state, 'queued');
  const item = d.item ?? '';
  s.launches[0].emit({ kind: 'accepted', uuid: item });
  await settle();
  assert.deepEqual(deliveryStates(s.got, c.id), ['queued', 'writing', 'accepted']);
  // ストリームに返っただけでは recorded にしない。会話ログに載ったときだけ。
  s.launches[0].emit({ kind: 'result', ok: true });
  await settle();
  assert.equal(deliveryStates(s.got, c.id).at(-1), 'accepted');
  writeLog(s, c, [item]);
  s.launches[0].emit({ kind: 'result', ok: true });
  await settle();
  assert.equal(deliveryStates(s.got, c.id).at(-1), 'recorded');
  assert.deepEqual(await s.stored(c.id), ['recorded']);
  s.service.close();
});

test('確認待ちの間の送信は held で待たせ、確認が済んだら流す', async () => {
  const s = setup();
  const c = await s.start();
  await s.send(c.id, 'k1');
  const l = s.launches[0];
  l.emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  const d = await s.send(c.id, 'k2', 'つぎ');
  await settle();
  // 確認待ちに自由文を流すと答えとして使われるので、流さない。
  assert.deepEqual(l.sent.map((m) => m.text), ['やあ']);
  assert.equal(deliveryStates(s.got, c.id).at(-1), 'held');
  l.emit({ kind: 'askEnd', id: 't1' });
  await settle();
  assert.deepEqual(l.sent.map((m) => m.text), ['やあ', 'つぎ']);
  assert.equal(l.sent[1].uuid, d.item);
  s.service.close();
});

test('同じ clientId は、サーバーを起こし直しても二重に流さない', async () => {
  const first = setup();
  const c = await first.start();
  const d = await first.send(c.id, 'k1');
  await first.send(c.id, 'k1');
  assert.equal(first.launches[0].sent.length, 1);
  first.service.close();

  // 会話ログに載っていないので、突き合わせで 1 回だけ届け直す。clientId の再送はそれに足さない。
  const second = setup(first.dir);
  await second.service.reconciled;
  const again = await second.send(c.id, 'k1');
  assert.equal(again.item, d.item);
  assert.deepEqual(second.launches.flatMap((l) => l.sent.map((m) => m.uuid)), [d.item]);
  second.service.close();
});

test('起こし直したとき、会話ログに uuid があれば recorded にして届け直さない', async () => {
  const first = setup();
  const c = await first.start();
  const d = await first.send(c.id, 'k1');
  first.service.close();
  writeLog(first, c, [d.item ?? '']);

  const second = setup(first.dir);
  await second.service.reconciled;
  assert.equal(second.launches.length, 0);
  assert.deepEqual(await second.stored(c.id), ['recorded']);
  second.service.close();
});

test('起こし直したとき、会話ログに無ければ resume してから同じ uuid で届け直す', async () => {
  const first = setup();
  const c = await first.start();
  const d = await first.send(c.id, 'k1', '本文');
  first.launches[0].emit({ kind: 'accepted', uuid: d.item ?? '' });
  await settle();
  first.service.close();

  const second = setup(first.dir);
  await second.service.reconciled;
  assert.equal(second.launches.length, 1);
  assert.deepEqual(second.launches[0].sent, [{ uuid: d.item, text: '本文' }]);
  assert.deepEqual(await second.stored(c.id), ['writing']);
  second.service.close();
});

test('claude が起動しないまま終わったら failed にして、理由と本文を残す', async () => {
  const s = setup();
  const c = await s.start();
  const d = await s.send(c.id, 'k1', '消えない本文');
  s.launches[0].emit({ kind: 'exit', error: 'PATH に claude が見つかりません' });
  await settle();
  const last = (s.bus.snapshot(`deliveries/${c.id}`)?.value as Delivery[]).at(-1);
  assert.deepEqual(last, { clientId: 'k1', state: 'failed', item: d.item, reason: 'PATH に claude が見つかりません' });
  const quiet = setup();
  const c2 = await quiet.start();
  await quiet.send(c2.id, 'k2');
  quiet.launches[0].emit({ kind: 'exit' });
  await settle();
  assert.equal((quiet.bus.snapshot(`deliveries/${c2.id}`)?.value as Delivery[])[0].reason, 'claude が起動しないまま終了しました');
  s.service.close();
  quiet.service.close();
});

test('サーバーを止めたときの exit は failed にしない', async () => {
  const s = setup();
  const c = await s.start();
  await s.send(c.id, 'k1');
  s.service.close();
  await settle();
  assert.deepEqual(deliveryStates(s.got, c.id), ['queued', 'writing']);
});

test('答え待ちの会話への送信は held にして流さず、済んだら流す', async () => {
  let hold: string | undefined = '権限の確認で止まっています';
  const s = setup(undefined, () => hold);
  const c = await s.start();
  const d = await s.send(c.id, 'k1');
  assert.equal(s.launches.length, 0);
  assert.deepEqual(await s.stored(c.id), ['held']);
  hold = undefined;
  s.service.releaseHeld(c.id);
  assert.deepEqual(s.launches[0].sent.map((m) => m.uuid), [d.item]);
  assert.deepEqual(await s.stored(c.id), ['writing']);
  s.service.close();
});

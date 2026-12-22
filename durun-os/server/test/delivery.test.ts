import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, Delivery, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage } from '../src/protocol.ts';
import { createWatch, tick } from './watch.ts';

const fakeDriver = () => {
  const launches: { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l = { opts, sent: [] as OutgoingMessage[], emit: on };
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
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
  const { changed, until } = createWatch();
  bus.connect((m) => void (got.push(m), changed()));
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
  return { dir, claude, bus, got, until, service, call, start, send, stored, ...fake };
};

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
  assert.deepEqual(deliveryStates(s.got, c.id), ['queued', 'writing', 'accepted']);
  // ストリームに返っただけでは recorded にしない。会話ログに載ったときだけ。
  s.launches[0].emit({ kind: 'result', ok: true });
  // 会話ログが無いので照合はファイルを読まず、積まれた処理が 1 巡すれば済んでいる。
  await tick();
  assert.equal(deliveryStates(s.got, c.id).at(-1), 'accepted');
  writeLog(s, c, [item]);
  s.launches[0].emit({ kind: 'result', ok: true });
  await s.until(() => deliveryStates(s.got, c.id).at(-1) === 'recorded');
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
  // 確認待ちに自由文を流すと答えとして使われるので、流さない。
  assert.deepEqual(l.sent.map((m) => m.text), ['やあ']);
  assert.equal(deliveryStates(s.got, c.id).at(-1), 'held');
  l.emit({ kind: 'askEnd', id: 't1' });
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
  await s.until(() => deliveryStates(s.got, c.id).at(-1) === 'failed');
  const last = (s.bus.snapshot(`deliveries/${c.id}`)?.value as Delivery[]).at(-1);
  assert.deepEqual(last, { clientId: 'k1', state: 'failed', item: d.item, reason: 'PATH に claude が見つかりません', failed: { text: '消えない本文', sender: { kind: 'human' } } });
  const quiet = setup();
  const c2 = await quiet.start();
  await quiet.send(c2.id, 'k2');
  quiet.launches[0].emit({ kind: 'exit' });
  await quiet.until(() => deliveryStates(quiet.got, c2.id).at(-1) === 'failed');
  assert.equal((quiet.bus.snapshot(`deliveries/${c2.id}`)?.value as Delivery[])[0].reason, 'claude が起動しないまま終了しました');
  s.service.close();
  quiet.service.close();
});

const undelivered = (s: ReturnType<typeof setup>, id: string) => s.service.conversationOf(id)?.undelivered;
const lostOf = (s: ReturnType<typeof setup>, id: string): (Delivery['failed'] | undefined)[] => (s.bus.snapshot(`deliveries/${id}`)?.value as Delivery[]).map((d) => d.failed);

test('届かなかった送信は会話の値に出て、起こし直しても残り、消すと本文も数えも無くなる', async () => {
  const first = setup();
  const c = await first.start();
  await first.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k1', text: '読んで', ...ATTACHED });
  first.launches[0].emit({ kind: 'exit', error: '落ちた' });
  await first.until(() => deliveryStates(first.got, c.id).at(-1) === 'failed');
  assert.deepEqual(undelivered(first, c.id), [{ clientId: 'k1', reason: '落ちた' }]);
  first.service.close();

  const s = setup(first.dir);
  await s.service.reconciled;
  assert.deepEqual(await s.stored(c.id), ['failed']);
  assert.deepEqual(undelivered(s, c.id), [{ clientId: 'k1', reason: '落ちた' }]);
  // 添付の中身は捨て、名前だけを残す。
  assert.deepEqual(lostOf(s, c.id), [{ text: '読んで', sender: { kind: 'human' }, files: ['a.png'] }]);
  assert.deepEqual(attached(s), []);
  const dismissed = await s.call('POST', `/api/host/conversations/${c.id}/cancel-delivery`, { clientId: 'k1' });
  assert.equal(dismissed.status, 200);
  assert.equal(undelivered(s, c.id), undefined);
  assert.deepEqual(lostOf(s, c.id), [undefined]);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/edit-delivery`, { clientId: 'k1', text: 'y' })).status, 409);
  s.service.close();
});

test('片付けた印の表が無い前からの DB では、過去の失敗を片付けたものとして始め、その後の失敗だけを数える', async () => {
  const first = setup();
  const c = await first.start();
  await first.send(c.id, 'old');
  first.launches[0].emit({ kind: 'exit', error: '落ちた' });
  await first.until(() => deliveryStates(first.got, c.id).at(-1) === 'failed');
  first.service.close();
  const db = new DatabaseSync(join(first.dir, 'data', 'conversations.db'));
  db.exec('DROP TABLE delivery_dismissed');
  db.close();

  const s = setup(first.dir);
  await s.service.reconciled;
  assert.equal(undelivered(s, c.id), undefined);
  await s.send(c.id, 'new');
  s.launches[0].emit({ kind: 'exit', error: 'また落ちた' });
  await s.until(() => undelivered(s, c.id) !== undefined);
  assert.deepEqual(undelivered(s, c.id), [{ clientId: 'new', reason: 'また落ちた' }]);
  s.service.close();

  // 表ができた後の失敗は、次の起動で片付けない。
  const again = setup(first.dir);
  await again.service.reconciled;
  assert.deepEqual(undelivered(again, c.id), [{ clientId: 'new', reason: 'また落ちた' }]);
  again.service.close();
});

test('届かなかった送信は、後に送信が重なっても片付くまで画面に配る', async () => {
  const s = setup();
  const c = await s.start();
  await s.send(c.id, 'lost');
  s.launches[0].emit({ kind: 'exit', error: '落ちた' });
  await s.until(() => deliveryStates(s.got, c.id).at(-1) === 'failed');
  for (let i = 0; i < 60; i++) await s.send(c.id, `k${i}`);
  await s.service.prepareResource(`deliveries/${c.id}`);
  assert.equal(lostOf(s, c.id).filter(Boolean).length, 1);
  s.service.close();
});

test('サーバーを止めたときの exit は failed にしない', async () => {
  const s = setup();
  const c = await s.start();
  await s.send(c.id, 'k1');
  s.service.close();
  // 止めた後の exit は受け取った所で捨てるので、積まれた処理が 1 巡すれば failed にする道は残らない。
  await tick();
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

/** 確認待ちで 2 つ目からの送信が待つ会話。 */
const waiting = async (s: ReturnType<typeof setup>) => {
  const c = await s.start();
  await s.service.prepareResource(`conversation/${c.id}`);
  await s.send(c.id, 'k1');
  s.launches[0].emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  const op = (name: string, body: unknown) => s.call('POST', `/api/host/conversations/${c.id}/${name}`, body);
  const items = () => (s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage).items.map((i) => i.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
  const last = () => (s.bus.snapshot(`deliveries/${c.id}`)?.value as Delivery[]).at(-1);
  return { c, op, items, last, answer: () => s.launches[0].emit({ kind: 'askEnd', id: 't1' }) };
};

test('待たせている送信は、本文を直すと同じ uuid と順番のまま、直した本文で届く', async () => {
  const s = setup();
  const w = await waiting(s);
  const d = await s.send(w.c.id, 'k2', 'まちがい');
  await s.send(w.c.id, 'k3', 'あと');
  const r = await w.op('edit-delivery', { clientId: 'k2', text: '直した' });
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as Delivery).unsent, { text: '直した', sender: { kind: 'human' }, can: { edit: true, cancel: true } });
  assert.deepEqual(w.items(), ['やあ', '直した', 'あと']);
  w.answer();
  assert.deepEqual(s.launches[0].sent.slice(1).map((m) => m.text), ['直した', 'あと']);
  assert.equal(s.launches[0].sent[1]?.uuid, d.item);
  assert.equal(w.last()?.unsent, undefined, '流した後は直せないので、中身も可否も配らない');
  s.service.close();
});

test('取り消した送信は履歴からも消えて届かず、同じ clientId の送り直しでも、起こし直しても届かない', async () => {
  const s = setup();
  const w = await waiting(s);
  await s.send(w.c.id, 'k2', '取り消す');
  assert.equal((await w.op('cancel-delivery', { clientId: 'k2' })).status, 200);
  assert.equal(w.last()?.state, 'cancelled');
  assert.deepEqual(w.items(), ['やあ']);
  await s.send(w.c.id, 'k2', '取り消す');
  w.answer();
  assert.deepEqual(s.launches[0].sent.map((m) => m.text), ['やあ']);
  s.service.close();
  const again = setup(s.dir);
  await again.service.reconciled;
  assert.ok(!again.launches.flatMap((l) => l.sent).some((m) => m.text === '取り消す'));
  again.service.close();
});

test('直すのも取り消すのも、流す前のその会話の送信だけ。断るときは理由を返す', async () => {
  const s = setup();
  const w = await waiting(s);
  const error = async (name: string, body: unknown) => {
    const r = await w.op(name, body);
    return [r.status, (r.body as { error: string }).error];
  };
  const sent = 'もう送り始めたので、直すことも取り消すこともできません';
  assert.deepEqual(await error('edit-delivery', { clientId: 'k1', text: 'x' }), [409, sent]);
  assert.deepEqual(await error('cancel-delivery', { clientId: 'k1' }), [409, sent]);
  assert.deepEqual(await error('cancel-delivery', { clientId: 'nope' }), [409, 'この会話で待っている送信ではありません']);
  const other = await s.start();
  assert.equal((await s.call('POST', `/api/host/conversations/${other.id}/cancel-delivery`, { clientId: 'k1' })).status, 409);
  await s.send(w.c.id, 'k2', 'x');
  assert.equal((await w.op('edit-delivery', { clientId: 'k2', text: ' ' })).status, 400);
  assert.equal((await w.op('cancel-delivery', {})).status, 400);
  assert.equal((await s.call('POST', '/api/host/conversations/none/cancel-delivery', { clientId: 'k2' })).status, 404);
  await w.op('cancel-delivery', { clientId: 'k2' });
  assert.deepEqual(await error('edit-delivery', { clientId: 'k2', text: 'x' }), [409, 'もう取り消した送信です']);
  s.service.close();
});

test('エージェントの送信は、送り手が分かり、人間は直せないが取り消せる', async () => {
  const s = setup();
  const w = await waiting(s);
  s.service.control.send(w.c.id, { clientId: 'a1', text: '別の会話から' }, { kind: 'agent', id: 'other' });
  const edit = { no: 'ほかの送り手の送信は直せません。取り消すことはできます' };
  assert.deepEqual(w.last()?.unsent, { text: '別の会話から', sender: { kind: 'agent', id: 'other' }, can: { edit, cancel: true } });
  assert.deepEqual(await w.op('edit-delivery', { clientId: 'a1', text: 'x' }), { status: 409, body: { error: edit.no } });
  assert.equal((await w.op('cancel-delivery', { clientId: 'a1' })).status, 200);
  w.answer();
  assert.equal(s.launches[0].sent.length, 1);
  s.service.close();
});

test('人間が止めたとき、流している途中だった送信は理由つきの failed になり、引き継いでも起こし直しても流れない', async () => {
  const s = setup();
  const c = await s.start();
  await s.send(c.id, 'k1', '捨てる');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/stop`)).status, 200);
  await s.until(() => deliveryStates(s.got, c.id).at(-1) === 'failed');
  assert.equal((s.bus.snapshot(`deliveries/${c.id}`)?.value as Delivery[])[0].reason, '止めました');
  const h = (await s.call('POST', `/api/host/conversations/${c.id}/handover`, { note: 'n' })).body as { to: string };
  assert.deepEqual(s.launches.at(-1)?.sent.map((m) => m.text.startsWith('「')), [true], h.to);
  s.service.close();
  const again = setup(s.dir);
  await again.service.reconciled;
  assert.ok(!again.launches.flatMap((l) => l.sent).some((m) => m.text === '捨てる'));
  again.service.close();
});

test('止めた直後に起こし直しても、新しいプロセスへ流した送信は failed にせず、会話ログに載っていた送信は recorded にする', async () => {
  const s = setup();
  const c = await s.start();
  const read = await s.send(c.id, 'k0', '読まれた');
  await s.send(c.id, 'k1', '捨てる');
  writeLog(s, c, [read.item ?? '']);
  await s.call('POST', `/api/host/conversations/${c.id}/stop`);
  await s.send(c.id, 'k2', '次');
  await s.until(() => deliveryStates(s.got, c.id).includes('failed'));
  assert.deepEqual(await s.stored(c.id), ['recorded', 'failed', 'writing']);
  assert.deepEqual(s.launches[1].sent.map((m) => m.text), ['次']);
  s.service.close();
});

/** 1 つ目のターンが終わり、作業中に送った 2 つ目の発言がまだ届いていない会話。 */
const between = async (s: ReturnType<typeof setup>) => {
  const c = await s.start();
  const first = await s.send(c.id, 'k1');
  await s.send(c.id, 'k2', '追加');
  const l = s.launches[0];
  l.emit({ kind: 'accepted', uuid: first.item ?? '' });
  l.emit({ kind: 'result', ok: true });
  const conv = () => s.service.conversationOf(c.id) as Conversation;
  const second = l.sent[1]?.uuid ?? '';
  return { c, l, conv, second };
};

test('作業中に送った発言が届くまでは、待機中でも、止める操作を理由つきで断る。届いて次のターンが始まると作業中になる', async () => {
  const s = setup();
  const { c, l, conv, second } = await between(s);
  assert.equal(conv().state, 'idle');
  for (const op of ['archive', 'trash', 'handover', 'release', 'switchAccount'] as const) assert.match((conv().can[op] as { no: string }).no ?? '', /まだ届いていません/, op);
  for (const [op, body] of [['archive'], ['handover', { note: 'n' }], ['release', { to: 'external' }]] as const) assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/${op}`, body)).status, 409, op);
  l.emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  assert.equal(conv().state, 'working');
  l.emit({ kind: 'accepted', uuid: second });
  l.emit({ kind: 'result', ok: true });
  assert.deepEqual([conv().state, conv().can.archive, conv().can.handover], ['idle', true, true]);
  s.service.close();
});

test('2 つ目のターンの間に会話が引き継ぎを頼んでも、ターンの終わりまで止めない', async () => {
  for (const started of [false, true]) {
    const s = setup();
    const { c, l, conv } = await between(s);
    if (started) l.emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
    s.service.requestHandover(c.id, '続き');
    await tick();
    await tick();
    assert.notEqual(conv().state, 'stopped');
    assert.equal(s.launches.length, 1);
    l.emit({ kind: 'result', ok: true });
    await s.until(() => s.launches.length === 2);
    s.service.close();
  }
});

test('clear の後に新しい id を知らせる init では、待機中の会話を作業中にしない', async () => {
  const s = setup();
  const c = await s.start();
  const d = await s.send(c.id, 'k1', '/clear');
  s.launches[0].emit({ kind: 'accepted', uuid: d.item ?? '' });
  s.launches[0].emit({ kind: 'result', ok: true });
  s.launches[0].emit({ kind: 'init', claudeSessionId: 'after-clear' });
  assert.equal(s.service.conversationOf(c.id)?.state, 'idle');
  s.service.close();
});

const ATTACHED = { attachments: [{ name: 'a.png', mediaType: 'image/png', data: 'AAAA' }] };
/** 添付の中身が残っている送信の clientId。 */
const attached = (s: { dir: string }): unknown[] => {
  const db = new DatabaseSync(join(s.dir, 'data', 'conversations.db'));
  const rows = db.prepare('SELECT client_id FROM delivery_attachments ORDER BY client_id').all();
  db.close();
  return rows.map((r) => r.client_id);
};

test('失敗した送信の添付は捨て、これから流す送信の添付は残す', async () => {
  const s = setup();
  const c = await s.start();
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k1', text: 'x', ...ATTACHED });
  assert.deepEqual(attached(s), ['k1']);
  s.launches[0].emit({ kind: 'exit', error: '落ちた' });
  await s.until(() => deliveryStates(s.got, c.id).at(-1) === 'failed');
  assert.deepEqual(attached(s), []);
  s.service.close();
});

test('起動のとき、これから流す送信のどれにも属さない添付の行を消す', async () => {
  const first = setup();
  const c = await first.start();
  await first.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'open', text: 'x', ...ATTACHED });
  first.service.close();
  const db = new DatabaseSync(join(first.dir, 'data', 'conversations.db'));
  db.prepare("INSERT INTO delivery_attachments VALUES ('orphan', '[]', '[]'), ('old', '[]', '[]')").run();
  db.prepare("INSERT INTO deliveries VALUES ('old', 'u', ?, 'x', '{}', 'failed', NULL, 1)").run(c.id);
  db.close();
  const again = setup(first.dir);
  await again.service.reconciled;
  assert.deepEqual(attached(again), ['open']);
  assert.equal(again.launches[0].sent[0].attachments?.length, 1);
  again.service.close();
});

test('その場で起動できない送信は failed と理由を返し、呼び手に返した分は届かなかった送信に残さない', async () => {
  const s = setup();
  const c = await s.start();
  s.driver.launch = () => {
    throw new Error('起動の失敗');
  };
  await s.call('POST', `/api/host/conversations/${c.id}/stop`);
  const d = await s.send(c.id, 'k1', '消えない本文');
  assert.deepEqual(d, { clientId: 'k1', state: 'failed', item: d.item, reason: '起動の失敗' });
  assert.equal(undelivered(s, c.id), undefined);
  await s.service.prepareResource(`deliveries/${c.id}`);
  assert.deepEqual(lostOf(s, c.id), [undefined]);
  // 画面が 1 度も「届かなかった」を見ないので、通知も出ない。
  const told = s.got.flatMap((m) => (m.kind === 'delta' && m.resource === 'conversations' ? (m.patch as { upsert: Conversation[] }).upsert : []));
  assert.deepEqual(told.filter((x) => x.undelivered?.length), []);
  s.service.close();
});

test('会話を始めるときの依頼がその場で失敗したら、答えで伝わらないので、届かなかった送信に残す', async () => {
  const s = setup();
  s.driver.launch = () => {
    throw new Error('起動の失敗');
  };
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir, prompt: '最初の依頼' })).body as Conversation;
  assert.deepEqual(undelivered(s, c.id)?.map((u) => u.reason), ['起動の失敗']);
  s.service.close();
});

test('compact がその場で失敗したら、理由つきで断る', async () => {
  const s = setup();
  const c = await s.start();
  await s.call('POST', `/api/host/conversations/${c.id}/stop`);
  writeLog(s, c, ['u1']);
  s.driver.launch = () => {
    throw new Error('起動の失敗');
  };
  const r = await s.call('POST', `/api/host/conversations/${c.id}/compact`, {});
  assert.deepEqual(r, { status: 409, body: { error: '起動の失敗' } });
  assert.equal(undelivered(s, c.id), undefined);
  s.service.close();
});

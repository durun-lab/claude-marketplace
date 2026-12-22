import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, ForkOptions, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { createWatch } from './watch.ts';

type Line = { type: string; uuid: string; parentUuid: string | null; timestamp: string; message: { id?: string; role: string; content: string } };

const at = (s: number): string => new Date(Date.UTC(2026, 11, 6, 0, 0, s)).toISOString();
const user = (uuid: string, parent: string | null, s: number): Line => ({ type: 'user', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'user', content: uuid } });
const asst = (uuid: string, parent: string, s: number, id: string): Line => ({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), message: { id, role: 'assistant', content: uuid } });
const jsonl = (lines: Line[]): string => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;

/** 偽の driver。fork は関数の forkSession と同じく、upTo の行までを uuid を振り直して新しい会話ログに写す。 */
const fakeDriver = (logDir: string) => {
  const launches: { opts: LaunchOptions; sent: OutgoingMessage[]; rewinds: string[]; closed: boolean; emit: (e: DriverEvent) => void }[] = [];
  const forks: { from: string; opts: ForkOptions }[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l = { opts, sent: [] as OutgoingMessage[], rewinds: [] as string[], closed: false, emit: on };
      launches.push(l);
      return {
        send: (m) => void l.sent.push(m),
        interrupt: async () => undefined,
        setModel: async () => undefined,
        answer: () => true,
        rewindFiles: async (id) => (l.rewinds.push(id), { ok: true, filesChanged: ['a.ts'] }),
        close: () => {
          l.closed = true;
          on({ kind: 'exit' });
        },
      };
    },
    fork: async (from, opts) => {
      forks.push({ from, opts });
      const src = readFileSync(join(logDir, `${from}.jsonl`), 'utf8').trim().split('\n').map((s) => JSON.parse(s) as Line);
      const end = opts.upTo ? src.findIndex((l) => l.uuid === opts.upTo) : src.length - 1;
      const copied = src.slice(0, end + 1).map((l) => ({ ...l, uuid: `f-${l.uuid}`, parentUuid: l.parentUuid && `f-${l.parentUuid}` }));
      const id = `fork${forks.length}`;
      writeFileSync(join(logDir, `${id}.jsonl`), jsonl(copied));
      return id;
    },
  };
  return { driver, launches, forks };
};

const setup = (dir = mkdtempSync(join(tmpdir(), 'ops-'))) => {
  const claude = join(dir, 'claude');
  const logDir = join(claude, 'projects', projectDirName(dir));
  mkdirSync(logDir, { recursive: true });
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const fake = fakeDriver(logDir);
  const { changed, until } = createWatch();
  bus.connect(() => changed());
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver: fake.driver, platform, titleOf: async () => undefined });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const post = (id: string, op: string, body: unknown = {}) => call('POST', `/api/host/conversations/${id}/${op}`, body);
  const get = async (id: string): Promise<Conversation> => ((await call('GET', '/api/host/conversations')).body as Conversation[]).find((c) => c.id === id) as Conversation;
  const history = async (id: string, q = ''): Promise<HistoryPage> => (await call('GET', `/api/host/conversations/${id}/history${q}`)).body as HistoryPage;
  const log = (sid: string, lines: Line[]): void => writeFileSync(join(logDir, `${sid}.jsonl`), jsonl(lines));
  const start = async (): Promise<Conversation> => (await call('POST', '/api/host/conversations', { cwd: dir })).body as Conversation;
  return { dir, bus, until, service, call, post, get, history, log, logDir, start, ...fake };
};

const ids = (p: HistoryPage): string[] => p.items.map((i) => i.id);
const BASE = [user('u1', null, 1), asst('a1', 'u1', 2, 'msg_1'), user('u2', 'a1', 3), asst('a2', 'u2', 4, 'msg_2')];

test('会話ログが無いうちは compact・clear・fork・rewind を理由つきで断る', async () => {
  const s = setup();
  const c = await s.start();
  for (const op of ['compact', 'clear', 'fork', 'rewind'] as const) assert.deepEqual(c.can[op], { no: 'まだ会話がありません' });
  const r = await s.post(c.id, 'clear');
  assert.deepEqual(r, { status: 409, body: { error: 'まだ会話がありません' } });
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('compact はスラッシュコマンドとして流し、同じ id の init では id の列を増やさない', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  assert.equal((await s.get(c.id)).can.compact, true);
  assert.equal((await s.post(c.id, 'compact', { instructions: '短く' })).status, 200);
  const l = s.launches[0];
  assert.equal(l.opts.resume, true);
  assert.equal(l.sent[0].text, '/compact 短く');
  l.emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  assert.equal((await s.get(c.id)).claudeSessionId, c.claudeSessionId);
  assert.equal((await s.post(c.id, 'command', { name: 'cost' })).status, 200);
  assert.equal(l.sent[1].text, '/cost');
  s.service.close();
});

test('compact のターンが終わったら、会話ログから読み直して区切りの項目を履歴に入れてから idle にする', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  await s.service.prepareResource(`conversation/${c.id}`);
  await s.post(c.id, 'compact');
  const l = s.launches[0];
  // 実物では compact_boundary はストリームの項目にならず、要約とコマンドの行は uuid の違う user の項目として届く。
  l.emit({ kind: 'compact' });
  l.emit({ kind: 'item', item: { id: 'stream-cmd', kind: 'user', at: 9, parts: [{ type: 'text', text: '<command-name>/compact</command-name>' }] } });
  // 実物の会話ログの形: 境界は parentUuid が null で、logicalParentUuid で前の鎖につながる。
  const more = [
    { type: 'system', subtype: 'stop_hook_summary', uuid: 'h1', parentUuid: 'a2', timestamp: at(5) },
    { type: 'system', subtype: 'compact_boundary', uuid: 'b1', parentUuid: null, logicalParentUuid: 'h1', timestamp: at(6), content: 'Conversation compacted' },
    { type: 'user', uuid: 'cs', parentUuid: 'b1', timestamp: at(7), isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: '要約' } },
    { type: 'user', uuid: 'cv', parentUuid: 'cs', timestamp: at(8), isMeta: true, message: { role: 'user', content: '<local-command-caveat>' } },
    { type: 'user', uuid: 'cc', parentUuid: 'cv', timestamp: at(9), message: { role: 'user', content: '<command-name>/compact</command-name>' } },
    { type: 'user', uuid: 'co', parentUuid: 'cc', timestamp: at(10), message: { role: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' } },
  ];
  appendFileSync(join(s.logDir, `${c.claudeSessionId}.jsonl`), more.map((x) => `${JSON.stringify(x)}\n`).join(''));
  // idle を知らせた時点で、手元の履歴はもう読み直してある。
  let atIdle: HistoryPage | undefined;
  s.bus.connect((m) => {
    if (m.kind === 'delta' && m.resource === 'conversations' && (m.patch as { upsert: Conversation[] }).upsert[0]?.state === 'idle') atIdle ??= structuredClone(s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage);
  });
  l.emit({ kind: 'result', ok: true });
  // 読み直しはファイルを読むので、idle の知らせが届くまで待つ。
  await s.until(() => atIdle !== undefined);
  assert.equal((await s.get(c.id)).state, 'idle');
  assert.ok(atIdle?.items.some((i) => i.kind === 'compact'));
  const live = s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage;
  assert.deepEqual(live.items.map((i) => [i.seq, i.id, i.kind]), [[0, 'u1', 'user'], [1, 'msg_1', 'assistant'], [2, 'u2', 'user'], [3, 'msg_2', 'assistant'], [4, 'b1', 'compact'], [5, 'cv', 'notice'], [6, 'cc', 'user'], [7, 'co', 'user']]);
  s.service.close();
});

test('clear の後は同じ会話に新しい id を連ね、履歴は区切りを挟んで通し番号でつながる', async () => {
  const first = setup();
  const c = await first.start();
  first.log(c.claudeSessionId, BASE);
  await first.service.prepareResource(`conversation/${c.id}`);
  assert.equal((await first.post(c.id, 'clear')).status, 200);
  const l = first.launches[0];
  assert.equal(l.sent[0].text, '/clear');
  l.emit({ kind: 'reset', trigger: 'clear' });
  l.emit({ kind: 'init', claudeSessionId: 'sid2' });
  const now = await first.get(c.id);
  assert.equal(now.id, c.id, '会話の id は変わらない');
  assert.equal(now.claudeSessionId, 'sid2');
  const live = first.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage;
  assert.deepEqual(live.items.at(-1)?.id, 'clear:sid2');
  assert.equal(live.items.at(-1)?.kind, 'clear');
  first.log('sid2', [user('u5', null, 10), asst('a5', 'u5', 11, 'msg_5')]);
  first.service.close();

  // 起こし直した後も、id の列の会話ログを古い順につないで読む。
  const second = setup(first.dir);
  const page = await second.history(c.id);
  assert.deepEqual(page.items.map((i) => [i.seq, i.id]), [[0, 'u1'], [1, 'msg_1'], [2, 'u2'], [3, 'msg_2'], [4, 'clear:sid2'], [5, 'u5'], [6, 'msg_5']]);
  const older = await second.history(c.id, '?before=5&limit=2');
  assert.deepEqual(ids(older), ['msg_2', 'clear:sid2']);
  assert.equal(older.hasMore, true);
  await second.post(c.id, 'send', { clientId: 'k', text: '続き' });
  assert.equal(second.launches[0].opts.claudeSessionId, 'sid2');
  // clear より前の項目からは fork も rewind もできない。
  assert.equal((await second.post(c.id, 'fork', { at: 'msg_1' })).status, 409);
  second.service.close();
});

test('fork は起動せずに会話を作り、stopped で一覧に出し、題名・情報・分かれた元を写す', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  assert.equal((await s.post(c.id, 'label', { key: 'notes.color', value: '赤' })).status, 200);
  assert.equal((await s.post(c.id, 'label', { key: 'color', value: '赤' })).status, 400);
  const r = await s.post(c.id, 'fork', { at: 'msg_1' });
  assert.equal(r.status, 200);
  const f = r.body as Conversation;
  assert.equal(s.launches.length, 0, 'fork は起動しない');
  assert.deepEqual(s.forks, [{ from: c.claudeSessionId, opts: { upTo: 'a1', title: `${c.title}（分岐）` } }]);
  assert.notEqual(f.id, c.id);
  assert.equal(f.state, 'stopped');
  assert.equal(f.claudeSessionId, 'fork1');
  assert.equal(f.title, `${c.title}（分岐）`);
  assert.deepEqual(f.labels, { 'notes.color': '赤' });
  assert.deepEqual(f.origin, { conversation: c.id, at: 'msg_1', kind: 'fork' });
  // 分かれた会話は、新しいコンテキストを作らず元と同じコンテキストに加わる。
  assert.ok(c.context);
  assert.equal(f.context, c.context);
  assert.deepEqual(s.service.contexts.read(c.context)?.conversations, [c.id, f.id]);
  assert.deepEqual(ids(await s.history(f.id)), ['f-u1', 'msg_1']);
  // at を省くと、今の枝の最後の項目まで。
  const all = (await s.post(c.id, 'fork')).body as Conversation;
  assert.equal(s.forks[1].opts.upTo, 'a2');
  assert.equal(all.origin?.at, 'msg_2');
  assert.equal(all.title, `${c.title}（分岐）`);
  // 分岐の分岐でも、題名に印を重ねない。
  assert.equal(((await s.post(f.id, 'fork')).body as Conversation).title, `${c.title}（分岐）`);
  s.service.close();
});

test('rewind は発言の時点にだけ戻し、最初の発言より前と、動いている間は断る', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  const rewind = (to: string, files = false) => s.post(c.id, 'rewind', { to, files, as: 'inPlace' });
  assert.deepEqual((await rewind('msg_1')).body, { error: '戻れるのは発言の時点だけです' });
  assert.deepEqual((await rewind('u1')).body, { error: '最初の発言より前には戻せません' });
  assert.deepEqual((await rewind('nope')).body, { error: 'その項目は今の会話にありません（clear より前か、別の枝です）' });
  assert.equal((await s.post(c.id, 'rewind', { to: 'u2' })).status, 400);
  await s.post(c.id, 'send', { clientId: 'k', text: 'x' });
  assert.deepEqual((await s.get(c.id)).can.rewind, { no: '動いている間は戻せません。止めてから戻してください' });
  assert.equal((await rewind('u2')).status, 409);
  s.service.close();
});

test('その場の rewind: 履歴から戻った先より後を消し、次の起動で resumeSessionAt を渡し、続きが書かれたら外す', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  await s.service.prepareResource(`conversation/${c.id}`);
  const r = await s.post(c.id, 'rewind', { to: 'u2', files: false, as: 'inPlace' });
  assert.equal(r.status, 200);
  assert.equal(s.launches.length, 0, '会話だけを戻すときは起動しない');
  assert.deepEqual(ids(await s.history(c.id)), ['u1', 'msg_1']);
  const live = s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage;
  assert.deepEqual(ids(live), ['u1', 'msg_1']);
  await s.post(c.id, 'send', { clientId: 'k', text: 'やり直し' });
  const l = s.launches[0];
  assert.equal(l.opts.resume, true);
  assert.equal(l.opts.resumeAt, 'a1');
  // Claude Code が戻った先から続きを書いた。
  appendFileSync(join(s.logDir, `${c.claudeSessionId}.jsonl`), jsonl([user(l.sent[0].uuid, 'a1', 20)]));
  l.emit({ kind: 'result', ok: true });
  assert.equal((await s.post(c.id, 'stop')).status, 200);
  assert.equal(l.closed, true);
  await s.post(c.id, 'send', { clientId: 'k2', text: '次' });
  assert.equal(s.launches[1].opts.resumeAt, undefined);
  s.service.close();
});

test('fork した会話では、写してきた時点へのファイルの rewind を断り、分かれた後の発言には戻せる', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  const f = (await s.post(c.id, 'fork', { at: 'msg_1' })).body as Conversation;
  // fork した会話で続きを話した。
  appendFileSync(join(s.logDir, `${f.claudeSessionId}.jsonl`), jsonl([user('u3', 'f-a1', 30), asst('a3', 'u3', 31, 'msg_3'), user('u4', 'a3', 32)]));
  const before = await s.post(f.id, 'rewind', { to: 'u3', files: true, as: 'inPlace' });
  assert.equal(before.status, 200);
  assert.deepEqual(s.launches[0].rewinds, ['u3']);
  assert.equal(s.launches[0].closed, true, '自分で起こしたプロセスは、戻した後に止める');
  // 写してきた発言（f-u1 は最初の発言なので、その次に写した発言を作る）。
  const g = (await s.post(c.id, 'fork')).body as Conversation;
  const refused = await s.post(g.id, 'rewind', { to: 'f-u2', files: true, as: 'inPlace' });
  assert.deepEqual(refused, { status: 409, body: { error: '分岐より前の時点には、ファイルを戻せません。分岐した会話はファイルの変更の履歴を持ちません' } });
  assert.equal(s.launches.length, 1, '断るときは起動しない');
  // 写してきた最初の発言でも、分岐の理由を先に返す。
  assert.equal(((await s.post(g.id, 'rewind', { to: 'f-u1', files: true, as: 'inPlace' })).body as { error: string }).error, refused.body && (refused.body as { error: string }).error);
  // 会話だけなら、写してきた時点にも戻せる。
  assert.equal((await s.post(g.id, 'rewind', { to: 'f-u2', files: false, as: 'inPlace' })).status, 200);
  // 元の会話は fork ではないので、ファイルにも戻せる。
  assert.equal((await s.post(c.id, 'rewind', { to: 'u2', files: true, as: 'fork' })).status, 200);
  s.service.close();
});

test('切り出しの rewind は、戻った先の直前までを写した新しい会話にし、元は変えない', async () => {
  const s = setup();
  const c = await s.start();
  s.log(c.claudeSessionId, BASE);
  const r = await s.post(c.id, 'rewind', { to: 'u2', files: false, as: 'fork' });
  const n = r.body as Conversation;
  assert.deepEqual(n.origin, { conversation: c.id, at: 'u2', kind: 'rewind' });
  assert.equal(s.forks[0].opts.upTo, 'a1');
  assert.deepEqual(ids(await s.history(n.id)), ['f-u1', 'msg_1']);
  assert.deepEqual(ids(await s.history(c.id)), ['u1', 'msg_1', 'u2', 'msg_2']);
  s.service.close();
});

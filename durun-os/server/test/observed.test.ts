import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName, type SessionRecord } from '@durun-os/claude-link/platform';
import type { SDKSessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, ConversationsPatch, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import type { Handover } from '../src/conversationsControl.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage } from '../src/protocol.ts';
import { echoing } from './watch.ts';

type Log = string[];

/** 起動を数える偽の driver。close は次の番で exit を返し、止まり終えを待つ手順を確かめられる。 */
const fakeDriver = (log: Log) => {
  const launches: { opts: LaunchOptions; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    fork: async () => 'forked',
    launch: (opts, on) => {
      const sent: OutgoingMessage[] = [];
      launches.push({ opts, emit: echoing(on, sent) });
      log.push('launch');
      return {
        send: (m) => void sent.push(m),
        interrupt: async () => undefined,
        setModel: async () => undefined,
        answer: () => false,
        rewindFiles: async () => ({ ok: false }),
        close: () => {
          log.push('close');
          setTimeout(() => (log.push('exit'), on({ kind: 'exit' })), 5);
        },
      };
    },
  };
  return { driver, launches };
};

const writeLog = (claude: string, cwd: string, sid: string, entrypoint: string): void => {
  const dir = join(claude, 'projects', projectDirName(cwd));
  mkdirSync(dir, { recursive: true });
  const lines = [
    { type: 'user', uuid: `${sid}-u`, parentUuid: null, entrypoint, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: 'やあ' } },
    { type: 'assistant', uuid: `${sid}-a`, parentUuid: `${sid}-u`, timestamp: '2026-12-06T00:00:02Z', message: { id: `${sid}-m`, role: 'assistant', content: [{ type: 'text', text: 'こんにちは' }] } },
  ];
  writeFileSync(join(dir, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
};

const info = (sessionId: string, cwd: string, summary: string): SDKSessionInfo => ({ sessionId, cwd, summary, lastModified: 1_000 });

const setup = (o: { infos?: SDKSessionInfo[]; gone?: boolean; openFails?: boolean; terminalStartMs?: number } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'observed-'));
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void got.push(m));
  const log: Log = [];
  const fake = fakeDriver(log);
  // dead は止まったプロセス。一覧と引き取りは同じ liveness を読む。
  const state = { records: [] as SessionRecord[], unreadable: 0, resumers: [] as number[] | undefined, gone: o.gone ?? true, sessionsCalls: 0, dead: new Set<number>(), onExit: (_pid: number): void => undefined };
  const opened: { cwd: string; claudeSessionId: string }[] = [];
  const handover: Handover = {
    records: () => ({ records: state.records, unreadable: state.unreadable }),
    resumers: async () => state.resumers,
    liveness: async (r) => ({ pid: r.pid, alive: !state.dead.has(r.pid), signal: !state.dead.has(r.pid) }),
    waitForExit: async (r) => {
      log.push(`wait ${r.pid}`);
      if (!state.gone) return false;
      state.dead.add(r.pid);
      state.onExit(r.pid);
      return true;
    },
    openTerminal: async (opts) => {
      log.push('open');
      if (o.openFails) throw new Error('wt が無い');
      opened.push(opts);
    },
    terminalCommand: (opts) => ({ file: 'cmd.exe', args: ['/c', 'start', 'wt.exe', '--resume', opts.claudeSessionId], cwd: opts.cwd, unsetEnv: ['CLAUDECODE'] }),
  };
  const service = createConversations({
    dataDir: join(dir, 'data'),
    bus,
    driver: fake.driver,
    platform,
    titleOf: async () => undefined,
    observed: {
      sessions: async () => (state.sessionsCalls++, o.infos ?? []),
      records: () => state.records,
    },
    handover,
    rescanMs: 1,
    ...(o.terminalStartMs === undefined ? {} : { terminalStartMs: o.terminalStartMs }),
  });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const list = async () => (await call('GET', '/api/host/conversations')).body as Conversation[];
  return { dir, claude, got, service, call, list, log, opened, state, ...fake };
};

const record = (sessionId: string, cwd: string, status: string): SessionRecord => ({ pid: 4242, sessionId, cwd, status, entrypoint: 'cli', updatedAt: 2_000 });

test('見るだけの一覧は、端末の会話だけを出し、-p の会話と持つ会話を外す。読むだけでは claude を起動しない', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'observed-cwd-'));
  const s = setup({ infos: [info('term', cwd, '端末の会話'), info('print', cwd, '-p の会話')] });
  writeLog(s.claude, cwd, 'term', 'cli');
  writeLog(s.claude, cwd, 'print', 'sdk-cli');
  const owned = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  const all = await s.list();
  assert.deepEqual(all.map((c) => [c.id, c.ownership]).sort(), [[owned.id, 'owned'], ['term', 'observed']].sort());
  const term = all.find((c) => c.id === 'term')!;
  assert.equal(term.state, 'stopped');
  assert.equal(term.title, '端末の会話');
  assert.equal(term.can.adopt, true);
  assert.notEqual(term.can.send, true);
  assert.notEqual(term.can.release, true);
  const page = (await s.call('GET', '/api/host/conversations/term/history')).body as HistoryPage;
  assert.deepEqual(page.items.map((i) => i.kind), ['user', 'assistant']);
  await s.service.prepareResource('conversation/term');
  assert.equal(s.launches.length, 0);
  assert.equal((await s.call('POST', '/api/host/conversations/term/send', { clientId: 'k', text: 'x' })).status, 409);
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('端末で動いている会話は、記録の status で状態を出し、送信も引き取りも理由つきで断る', async () => {
  const s = setup();
  s.state.records = [record('live', s.dir, 'busy')];
  const c = (await s.list()).find((x) => x.id === 'live')!;
  assert.equal(c.ownership, 'observed');
  assert.equal(c.state, 'working');
  assert.deepEqual(c.can.adopt, { no: '端末で動いています。終了すると引き取れます' });
  assert.deepEqual(c.can.send, { no: '端末で動いています。終了すると引き取れます' });
  // 記録が idle に変わると、差分で流れる。
  s.state.records = [record('live', s.dir, 'idle')];
  await s.service.refreshObserved();
  const last = s.got.filter((m) => m.kind === 'delta' && m.resource === 'conversations').at(-1) as Extract<BusMessage, { kind: 'delta' }>;
  assert.equal((last.patch as ConversationsPatch).upsert[0].state, 'idle');
  s.service.close();
});

test('引き取り: 端末のプロセスが止まり終えなければ断り、止まり終えたら同じ id を resume して持つ', async () => {
  const s = setup({ infos: [], gone: false });
  writeLog(s.claude, s.dir, 'term', 'cli');
  s.state.records = [record('term', s.dir, 'idle')];
  await s.list();
  const refused = await s.call('POST', '/api/host/conversations/term/adopt');
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body, { error: '端末で動いています。終了すると引き取れます' });
  assert.equal(s.launches.length, 0);

  // 端末で /exit した直後。記録は残っているが、待つ間に止まり終える。
  s.state.gone = true;
  const ok = await s.call('POST', '/api/host/conversations/term/adopt');
  assert.equal(ok.status, 200);
  const c = ok.body as Conversation;
  assert.equal(c.id, 'term');
  assert.equal(c.ownership, 'owned');
  assert.equal(c.state, 'idle');
  assert.equal(c.can.send, true);
  assert.deepEqual(s.log, ['wait 4242', 'wait 4242', 'launch']);
  assert.equal(s.launches[0].opts.resume, true);
  assert.equal(s.launches[0].opts.claudeSessionId, 'term');
  s.state.records = [];
  const all = await s.list();
  assert.deepEqual(all.map((x) => [x.id, x.ownership]), [['term', 'owned']]);
  assert.deepEqual((await s.call('POST', '/api/host/conversations/term/adopt')).body, { error: '持つセッションです' });
  s.service.close();
});

test('引き取り: 会話ログが無ければ断る。無い id は 404', async () => {
  const s = setup();
  s.state.records = [record('nolog', s.dir, 'idle')];
  await s.list();
  s.state.gone = true;
  assert.deepEqual((await s.call('POST', '/api/host/conversations/nolog/adopt')).body, { error: '会話ログが見つかりません' });
  assert.equal((await s.call('POST', '/api/host/conversations/none/adopt')).status, 404);
  s.service.close();
});

test('端末で続ける: 作業中は断り、止まり終えてから端末を開き、見るだけになる。引き取り直すと持つ会話に戻る', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId, 'sdk-ts');
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  assert.deepEqual((await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' })).body, { error: '作業中です。ターンが終わると端末で続けられます' });
  s.launches[0].emit({ kind: 'result', ok: true });
  assert.equal((await s.list())[0].can.release, true);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal' })).status, 409);

  const ok = await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' });
  assert.equal(ok.status, 200);
  assert.deepEqual(s.log, ['launch', 'close', 'exit', 'open']);
  assert.deepEqual(s.opened, [{ cwd: s.dir, claudeSessionId: c.claudeSessionId }]);
  const released = (await s.list()).find((x) => x.id === c.id)!;
  assert.equal(released.ownership, 'observed');
  assert.notEqual(released.can.send, true);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k2', text: 'y' })).status, 409);
  assert.deepEqual((await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' })).body, { error: 'もう端末で続けています' });

  // 端末の claude が記録を書き、/exit で消すまでを再現する。
  s.state.records = [record(c.claudeSessionId, s.dir, 'idle')];
  await s.service.refreshObserved();
  s.state.records = [];
  await s.service.refreshObserved();
  const back = await s.call('POST', `/api/host/conversations/${c.id}/adopt`);
  assert.equal(back.status, 200);
  assert.equal((back.body as Conversation).ownership, 'owned');
  assert.equal(s.launches[1].opts.resume, true);
  s.service.close();
});

test('端末で続ける: 端末を開けなければ、持つ会話のまま理由を返す', async () => {
  const s = setup({ openFails: true });
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  const r = await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' });
  assert.deepEqual(r.body, { error: '端末を開けませんでした: wt が無い' });
  assert.equal((await s.list())[0].ownership, 'owned');
  s.service.close();
});

test('引き取りの競り合い: 端末へ渡した直後、端末の claude の記録ができるまでは starting と出し、引き取りを断る', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId, 'sdk-ts');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' })).status, 200);
  const waiting = (await s.list()).find((x) => x.id === c.id)!;
  assert.equal(waiting.state, 'starting');
  assert.deepEqual(waiting.can.adopt, { no: '端末の起動を待っています。端末を閉じたら少し待ってから引き取ってください' });
  assert.deepEqual((await s.call('POST', `/api/host/conversations/${c.id}/adopt`)).body, { error: '端末の起動を待っています。端末を閉じたら少し待ってから引き取ってください' });
  // 記録が現れると端末で動いていると出し、待ちは終わる。
  s.state.records = [record(c.claudeSessionId, s.dir, 'idle')];
  await s.service.refreshObserved();
  assert.equal((await s.list()).find((x) => x.id === c.id)!.state, 'idle');
  s.service.close();
});

test('引き取りの競り合い: 記録が無くても、その id を --resume で開いているプロセスが動いていれば断る', async () => {
  const s = setup({ gone: false });
  writeLog(s.claude, s.dir, 'term', 'cli');
  s.state.records = [record('term', s.dir, 'idle')];
  await s.list();
  // 端末の claude が記録を書き直している最中で、記録が読めない。
  s.state.records = [];
  s.state.resumers = [777];
  assert.deepEqual((await s.call('POST', '/api/host/conversations/term/adopt')).body, { error: '端末で動いています。終了すると引き取れます' });
  assert.deepEqual(s.log, ['wait 777']);
  s.state.resumers = undefined;
  assert.deepEqual((await s.call('POST', '/api/host/conversations/term/adopt')).body, { error: '端末のプロセスを確かめられませんでした' });
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('引き取りの競り合い: 読めないセッション記録が残る間は、止まったとみなさず断る', async () => {
  const s = setup();
  writeLog(s.claude, s.dir, 'term', 'cli');
  s.state.records = [record('term', s.dir, 'idle')];
  await s.list();
  s.state.records = [];
  s.state.unreadable = 1;
  assert.deepEqual((await s.call('POST', '/api/host/conversations/term/adopt')).body, { error: '読めないセッション記録があります。少し待ってから引き取ってください' });
  s.state.unreadable = 0;
  assert.equal((await s.call('POST', '/api/host/conversations/term/adopt')).status, 200);
  s.service.close();
});

test('引き取りの競り合い: 端末が記録を書かないまま待ちの上限を過ぎたら、引き取れる', async (t) => {
  // 上限は偽の時計で進める。進めるまでは、負荷があっても上限を過ぎない。
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup({ terminalStartMs: 30 });
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId, 'sdk-ts');
  await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' });
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/adopt`)).status, 409);
  t.mock.timers.tick(30);
  assert.equal((await s.list()).find((x) => x.id === c.id)!.state, 'stopped');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/adopt`)).status, 200);
  s.service.close();
});

test('端末で続ける（呼び手が起動）: サーバーは端末を開かず起動の中身を返し、呼び手が失敗を知らせると持つ会話に戻る', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  const r = await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external', launcher: 'caller' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { launch: { file: 'cmd.exe', args: ['/c', 'start', 'wt.exe', '--resume', c.claudeSessionId], cwd: s.dir, unsetEnv: ['CLAUDECODE'] } });
  assert.deepEqual(s.opened, []);
  const waiting = (await s.list()).find((x) => x.id === c.id)!;
  assert.equal(waiting.ownership, 'observed');
  assert.equal(waiting.state, 'starting');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/release-abort`)).status, 200);
  assert.equal((await s.list()).find((x) => x.id === c.id)!.ownership, 'owned');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/release-abort`)).status, 409);
  s.service.close();
});

test('引き取りの判定: 一覧が端末で動いていると出した記録は、引き取りでも生きていると判定する（同じ判定を使う）', async () => {
  const s = setup({ gone: false, infos: [{ sessionId: 'term', cwd: '', summary: '端末の会話', lastModified: 1_000 }] });
  writeLog(s.claude, s.dir, 'term', 'cli');
  s.state.records = [record('term', s.dir, 'idle')];
  const seen = (await s.list()).find((x) => x.id === 'term')!;
  assert.equal(seen.state, 'idle');
  assert.equal((await s.call('POST', '/api/host/conversations/term/adopt')).status, 409);
  // PID が再利用された記録は、一覧でも止まったと出し、引き取りも通す。
  s.state.dead.add(4242);
  assert.equal((await s.list()).find((x) => x.id === 'term')!.state, 'stopped');
  assert.equal((await s.call('POST', '/api/host/conversations/term/adopt')).status, 200);
  s.service.close();
});

test('引き取りの判定: 止まったのを見た直後に、別のプロセスが同じ会話を開き直していれば断る（信頼の確認の後など）', async () => {
  const s = setup();
  writeLog(s.claude, s.dir, 'term', 'cli');
  s.state.records = [record('term', s.dir, 'idle')];
  await s.list();
  // 4242 が止まると同時に、5353 が同じ id で起動して記録を書く。5353 は止まらない。
  s.state.onExit = (pid) => {
    if (pid !== 4242) return;
    s.state.records = [{ ...record('term', s.dir, 'idle'), pid: 5353 }];
    s.state.gone = false;
  };
  const r = await s.call('POST', '/api/host/conversations/term/adopt');
  assert.deepEqual(r.body, { error: '端末で動いています。終了すると引き取れます' });
  assert.deepEqual(s.log, ['wait 4242', 'wait 5353']);
  // 判定の材料は session-check が読めるように残る。
  const why = (await s.call('GET', '/api/host/conversations/term/liveness')).body as { last: { records: { pid: number; alive: boolean }[] }[] };
  assert.deepEqual(why.last.map((x) => x.records.map((r) => [r.pid, r.alive])), [[[4242, true]], [[5353, true]]]);
  s.service.close();
});

/** OS の端末へ渡せる、待機中の持つ会話。scanning は、止まり終えた後に端末のプロセスを探す間に 1 度呼ばれる。 */
const releasing = async (s: ReturnType<typeof setup>, scanning: () => void) => {
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId, 'sdk-ts');
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/resume`)).status, 200);
  s.launches[0].emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  let scanned = false;
  Object.defineProperty(s.state, 'resumers', { get: () => (scanned || ((scanned = true), scanning()), []) });
  return { c, op: (name: string, body?: unknown) => s.call('POST', `/api/host/conversations/${c.id}/${name}`, body) };
};

test('端末で続ける: 止める間と端末のプロセスを探す間に届いた送信・再開・rewind は断り、SDK を起こさずに端末だけを開く', async () => {
  const s = setup();
  const during: Promise<{ status: number; body?: unknown }>[] = [];
  const poke = () => during.push(r.op('send', { clientId: `k${during.length}`, text: 'x' }), r.op('resume'), r.op('rewind', { to: 'u', files: true, as: 'inPlace' }));
  const r = await releasing(s, poke);
  const done = r.op('release', { to: 'external' });
  poke();
  assert.equal((await done).status, 200);
  assert.equal(during.length, 6);
  for (const d of await Promise.all(during)) assert.match(JSON.stringify(d), /"status":409.*途中です/);
  assert.deepEqual(s.log, ['launch', 'close', 'exit', 'open']);
  s.service.close();
});

test('端末で続ける: 端末を開く直前に書き手がいれば、OS の端末を開かない', async () => {
  const s = setup();
  const r = await releasing(s, () => {
    const db = new DatabaseSync(join(s.dir, 'data', 'conversations.db'));
    db.prepare("INSERT INTO writers VALUES (?, 'sdk', NULL, 1, NULL)").run(r.c.id);
    db.close();
  });
  for (const launcher of ['server', 'caller']) assert.deepEqual(await r.op('release', { to: 'external', launcher }), { status: 409, body: { error: '持つセッションが動いています' } });
  assert.deepEqual(s.opened, []);
  assert.equal((await s.list())[0].ownership, 'owned');
  s.service.close();
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnv, createDriver, type DriverEvent, launchEnv, loginCommand, type QueryFn, sentParts, terminalCommand } from '../src/driver.ts';
import type { PlatformEnv } from '../src/platform.ts';

const platform: PlatformEnv = { os: 'darwin', env: { PATH: '/bin', HOME: '/h' }, home: '/h' };
const exists = (): boolean => true;
const noRewind = async () => ({ canRewind: false });

/** 発言 1 つごとに、返ってきた発言、書き途中、確定、ターンの終わりを返す偽の query。 */
const fakeQuery = () => {
  const seen: { options?: Options; inputs: SDKUserMessage[]; closed: boolean } = { inputs: [], closed: false };
  const query: QueryFn = ({ prompt, options }) => {
    seen.options = options;
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      yield { type: 'system', subtype: 'init', session_id: 'cs1', model: 'm', claude_code_version: '2.1.337' } as unknown as SDKMessage;
      for await (const m of prompt) {
        seen.inputs.push(m);
        const ev = (event: unknown) => ({ type: 'stream_event', event, parent_tool_use_id: null, uuid: 'x', session_id: 'cs1' }) as unknown as SDKMessage;
        yield { ...m, isReplay: true, session_id: 'cs1' } as unknown as SDKMessage;
        yield ev({ type: 'message_start', message: { id: 'msg_1' } });
        yield ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        yield ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'こん' } });
        yield ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'にちは' } });
        yield { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'こんにちは' }] }, parent_tool_use_id: null, uuid: 'a1', session_id: 'cs1' } as unknown as SDKMessage;
        yield ev({ type: 'message_stop' });
        yield { type: 'result', subtype: 'success', is_error: false } as unknown as SDKMessage;
      }
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => void (seen.closed = true) });
  };
  return { query, seen };
};

/** 偽の query は Promise だけで進むので、積まれた処理を 1 巡させれば出尽くす。 */
const settle = () => new Promise((r) => setImmediate(r));

test('起動の引数: PATH の claude、発言を返させる引数、利用者の設定、決めておいた id', async () => {
  const { query, seen } = fakeQuery();
  const driver = createDriver({ query, platform, exists });
  driver.launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' }, () => undefined);
  await settle();
  assert.equal(seen.options?.pathToClaudeCodeExecutable, '/bin/claude');
  assert.deepEqual(seen.options?.extraArgs, { 'replay-user-messages': null, 'include-hook-events': null });
  assert.deepEqual(seen.options?.settingSources, ['user', 'project', 'local']);
  assert.equal(seen.options?.sessionId, 'cs1');
  assert.equal(seen.options?.resume, undefined);
  assert.equal(seen.options?.env?.DURUN_OS_CONVERSATION, 'c1');
  driver.launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: true, cwd: '/w' }, () => undefined);
  assert.equal(seen.options?.resume, 'cs1');
  assert.equal(seen.options?.sessionId, undefined);
});

test('発言を uuid 付きで流し、書き途中から確定までを同じ id の項目で受ける', async () => {
  const { query, seen } = fakeQuery();
  const events: DriverEvent[] = [];
  const proc = createDriver({ query, platform, exists }).launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' }, (e) => events.push(e));
  proc.send({ uuid: 'u-1', text: 'やあ' });
  await settle();
  assert.equal(seen.inputs[0].uuid, 'u-1');
  assert.deepEqual(seen.inputs[0].message, { role: 'user', content: 'やあ' });
  assert.deepEqual(events[0], { kind: 'init', claudeSessionId: 'cs1', model: 'm', version: '2.1.337' });
  assert.deepEqual(events[1], { kind: 'accepted', uuid: 'u-1' });
  const items = events.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
  assert.equal(items[0].id, 'u-1');
  const drafts = items.filter((i) => i.id === 'msg_1' && i.draft).map((i) => i.parts[0]);
  assert.deepEqual(drafts.at(-1), { type: 'text', text: 'こんにちは' });
  assert.ok(drafts.some((p) => p.type === 'text' && p.text === 'こん'));
  const final = items.filter((i) => i.id === 'msg_1' && !i.draft);
  assert.ok(final.length >= 1);
  assert.deepEqual(final.at(-1)?.parts, [{ type: 'text', text: 'こんにちは' }]);
  assert.deepEqual(events.find((e) => e.kind === 'result'), { kind: 'result', ok: true });
  proc.close();
  await settle();
  assert.equal(seen.closed, true);
  assert.deepEqual(events.at(-1), { kind: 'exit' });
});

/** init の後、canUseTool を呼んで結果を待ち、その結果を残して終わる偽の query。 */
const askingQuery = (calls: { tool: string; input: Record<string, unknown>; id: string }[]) => {
  const results: unknown[] = [];
  const query: QueryFn = ({ options }) => {
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      yield { type: 'system', subtype: 'init', session_id: 'cs1', model: 'm', claude_code_version: '2' } as unknown as SDKMessage;
      const ac = new AbortController();
      const asks = calls.map((c) => options.canUseTool?.(c.tool, c.input, { signal: ac.signal, toolUseID: c.id, requestId: 'r' }));
      for (const a of asks) results.push(await a);
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined });
  };
  return { query, results };
};

const launchArgs = { conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' };

test('確認が来たら ask を流し、答えると canUseTool の Promise が解ける', async () => {
  const { query, results } = askingQuery([
    { tool: 'Bash', input: { command: 'ls' }, id: 't1' },
    { tool: 'AskUserQuestion', input: { questions: [{ question: '色は？' }] }, id: 't2' },
  ]);
  const events: DriverEvent[] = [];
  const proc = createDriver({ query, platform, exists }).launch(launchArgs, (e) => events.push(e));
  await settle();
  const asks = events.flatMap((e) => (e.kind === 'ask' ? [e.pending] : []));
  assert.deepEqual(asks, [
    { id: 't1', kind: 'permission', tool: 'Bash', input: { command: 'ls' } },
    { id: 't2', kind: 'question', questions: [{ question: '色は？' }] },
  ]);
  assert.equal(proc.answer('t1', { kind: 'permission', allow: true }), true);
  assert.equal(proc.answer('t1', { kind: 'permission', allow: true }), false);
  assert.equal(proc.answer('t2', { kind: 'question', answers: { '色は？': '赤' } }), true);
  await settle();
  assert.deepEqual(results, [
    { behavior: 'allow', updatedInput: { command: 'ls' } },
    { behavior: 'allow', updatedInput: { questions: [{ question: '色は？' }], answers: { '色は？': '赤' } } },
  ]);
  assert.deepEqual(events.filter((e) => e.kind === 'askEnd'), [{ kind: 'askEnd', id: 't1' }, { kind: 'askEnd', id: 't2' }]);
});

test('同じ toolUseID の再呼び出しは二重に配らず、同じ答えを返す', async () => {
  const { query, results } = askingQuery([
    { tool: 'Bash', input: {}, id: 't1' },
    { tool: 'Bash', input: {}, id: 't1' },
  ]);
  const events: DriverEvent[] = [];
  const proc = createDriver({ query, platform, exists }).launch(launchArgs, (e) => events.push(e));
  await settle();
  assert.equal(events.filter((e) => e.kind === 'ask').length, 1);
  proc.answer('t1', { kind: 'permission', allow: false, message: 'だめ' });
  await settle();
  assert.deepEqual(results, [{ behavior: 'deny', message: 'だめ' }, { behavior: 'deny', message: 'だめ' }]);
});

test('プロセスが止まると、待ちを deny で片付けてから exit を流す', async () => {
  let ask: Promise<unknown> | undefined;
  const query: QueryFn = ({ options }) => {
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      ask = options.canUseTool?.('Bash', {}, { signal: new AbortController().signal, toolUseID: 't1', requestId: 'r' });
      throw new Error('落ちた');
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined });
  };
  const events: DriverEvent[] = [];
  createDriver({ query, platform, exists }).launch(launchArgs, (e) => events.push(e));
  await settle();
  assert.deepEqual(await ask, { behavior: 'deny', message: '落ちた' });
  assert.deepEqual(events.map((e) => e.kind), ['ask', 'askEnd', 'exit']);
});

test('PATH に claude が無ければ起動せず、理由つきで終わる', async () => {
  const { query, seen } = fakeQuery();
  const events: DriverEvent[] = [];
  createDriver({ query, platform, exists: () => false }).launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' }, (e) => events.push(e));
  await settle();
  assert.equal(seen.options, undefined);
  assert.deepEqual(events, [{ kind: 'exit', error: 'PATH に claude が見つかりません' }]);
});

test('フック: コールバックを渡し、呼ばれたら事実として流す。利用者のフックと compact はストリームから拾う', async () => {
  const seen: { options?: Options } = {};
  const query: QueryFn = ({ options }) => {
    seen.options = options;
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      yield { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'lint', hook_event: 'PostToolUse' } as unknown as SDKMessage;
      yield { type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'lint', hook_event: 'PostToolUse', outcome: 'error', exit_code: 2, stderr: ' bad \n' } as unknown as SDKMessage;
      yield { type: 'system', subtype: 'compact_boundary' } as unknown as SDKMessage;
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined });
  };
  const events: DriverEvent[] = [];
  createDriver({ query, platform, exists }).launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' }, (e) => events.push(e));
  await settle();
  const response = events.find((e) => e.kind === 'hook' && e.from === 'stream' && e.payload.phase === 'response');
  assert.deepEqual(response?.kind === 'hook' && response.payload, { phase: 'response', hookId: 'h1', hookName: 'lint', outcome: 'error', exitCode: 2, stderr: 'bad' });
  assert.ok(events.some((e) => e.kind === 'compact'));
  const callback = seen.options?.hooks?.PreToolUse?.[0].hooks[0];
  assert.ok(callback);
  const out = await callback({ hook_event_name: 'PreToolUse', agent_id: 'sub' } as never, undefined, { signal: new AbortController().signal });
  assert.deepEqual(out, {});
  const fact = events.find((e) => e.kind === 'hook' && e.from === 'callback');
  assert.equal(fact?.kind === 'hook' && fact.name, 'PreToolUse');
  assert.equal(fact?.kind === 'hook' && fact.payload.agentId, 'sub');
});

test('子の環境: 親のセッションの値とアカウントの値を外して渡す', async () => {
  const { query, seen } = fakeQuery();
  const env = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/a', HOME: '/h' };
  createDriver({ query, platform: { ...platform, env }, exists }).launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: false, cwd: '/w' }, () => undefined);
  await settle();
  assert.deepEqual(Object.keys(seen.options?.env ?? {}).sort(), ['DURUN_OS_CONVERSATION', 'HOME', 'PATH']);
});

test('チェックポイントをいつも有効にし、その場の rewind は resume に resumeSessionAt を足す', async () => {
  const { query, seen } = fakeQuery();
  const driver = createDriver({ query, platform, exists });
  driver.launch({ ...launchArgs, resume: true, resumeAt: 'a3' }, () => undefined);
  assert.equal(seen.options?.enableFileCheckpointing, true);
  assert.equal(seen.options?.resume, 'cs1');
  assert.equal(seen.options?.resumeSessionAt, 'a3');
  // 新しく始めるときは resumeSessionAt を渡さない（sessionId と一緒には渡せない）。
  driver.launch({ ...launchArgs, resumeAt: 'a3' }, () => undefined);
  assert.equal(seen.options?.resumeSessionAt, undefined);
});

test('MCP サーバーは引数に載せず標準入力で、確認なしのツールは起動の引数で渡し、渡さなければ何も足さない', async () => {
  const { query, seen } = fakeQuery();
  const driver = createDriver({ query, platform, exists });
  const mcpServers = { 'durun-os': { type: 'http' as const, url: 'http://127.0.0.1:7340/mcp/c1' } };
  driver.launch({ ...launchArgs, mcpServers, allowedTools: ['mcp__durun-os__durun-os'] }, () => undefined);
  assert.deepEqual(seen.options?.mcpServers, mcpServers);
  assert.equal(seen.options?.mcpServersDelivery, 'initialize');
  assert.deepEqual(seen.options?.allowedTools, ['mcp__durun-os__durun-os']);
  driver.launch(launchArgs, () => undefined);
  assert.equal(seen.options?.mcpServers, undefined);
  assert.equal(seen.options?.mcpServersDelivery, undefined);
  assert.equal(seen.options?.allowedTools, undefined);
});

test('モデルと権限モードは起動の引数へそのまま渡し、渡さなければ足さない', () => {
  const { query, seen } = fakeQuery();
  const driver = createDriver({ query, platform, exists });
  driver.launch({ ...launchArgs, model: 'opus', permissionMode: 'acceptEdits' }, () => undefined);
  assert.equal(seen.options?.model, 'opus');
  assert.equal(seen.options?.permissionMode, 'acceptEdits');
  driver.launch(launchArgs, () => undefined);
  assert.equal(seen.options?.model, undefined);
  assert.equal(seen.options?.permissionMode, undefined);
});

test('rewindFiles は query の結果を写し、失敗は理由つきの ok: false にする', async () => {
  const calls: string[] = [];
  let fail = false;
  const query: QueryFn = () =>
    Object.assign((async function* (): AsyncGenerator<SDKMessage> {})(), {
      interrupt: async () => undefined,
      rewindFiles: async (id: string) => {
        calls.push(id);
        if (fail) throw new Error('チェックポイントがありません');
        return { canRewind: true, filesChanged: ['a.ts'], insertions: 1 };
      },
      close: () => undefined,
    });
  const proc = createDriver({ query, platform, exists }).launch(launchArgs, () => undefined);
  assert.deepEqual(await proc.rewindFiles('u1'), { ok: true, filesChanged: ['a.ts'] });
  fail = true;
  assert.deepEqual(await proc.rewindFiles('u2'), { ok: false, error: 'チェックポイントがありません' });
  assert.deepEqual(calls, ['u1', 'u2']);
});

test('fork は関数の forkSession を呼び、起動しない。dir は渡さない', async () => {
  const forks: { id: string; options: unknown }[] = [];
  const { query, seen } = fakeQuery();
  const driver = createDriver({ query, platform, exists, fork: async (id, options) => (forks.push({ id, options }), { sessionId: 'new' }) });
  assert.equal(await driver.fork('cs1', { upTo: 'a2', title: '題（分岐）' }), 'new');
  assert.equal(await driver.fork('cs1', {}), 'new');
  assert.deepEqual(forks, [
    { id: 'cs1', options: { upToMessageId: 'a2', title: '題（分岐）' } },
    { id: 'cs1', options: {} },
  ]);
  assert.equal(seen.options, undefined);
});

test('conversation_reset は reset として流す', async () => {
  const query: QueryFn = () =>
    Object.assign(
      (async function* (): AsyncGenerator<SDKMessage> {
        yield { type: 'conversation_reset', new_conversation_id: 'cs2', uuid: 'x', session_id: 'cs1', trigger: 'clear' } as unknown as SDKMessage;
        yield { type: 'system', subtype: 'init', session_id: 'cs2', model: 'm', claude_code_version: '2' } as unknown as SDKMessage;
      })(),
      { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined },
    );
  const events: DriverEvent[] = [];
  createDriver({ query, platform, exists }).launch(launchArgs, (e) => events.push(e));
  await settle();
  assert.deepEqual(events.slice(0, 2), [{ kind: 'reset', trigger: 'clear' }, { kind: 'init', claudeSessionId: 'cs2', model: 'm', version: '2' }]);
});
test('端末の TUI: 持つセッションと同じ環境で、PATH の claude を --resume で起動し、フックと MCP は引数の JSON で渡す', () => {
  const env = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', HOME: '/h' };
  const p = { ...platform, env };
  const cmd = terminalCommand({ conversation: 'c1', claudeSessionId: 'cs1', cwd: '/w', settings: { hooks: {} }, mcpConfig: { mcpServers: {} } }, { platform: p, exists });
  assert.deepEqual(cmd?.args, ['--resume', 'cs1', '--settings', '{"hooks":{}}', '--mcp-config', '{"mcpServers":{}}']);
  assert.equal(cmd?.cwd, '/w');
  assert.deepEqual(cmd?.env, claudeEnv(p, 'c1'));
  assert.deepEqual(Object.keys(cmd?.env ?? {}).sort(), ['DURUN_OS_CONVERSATION', 'HOME', 'PATH']);
  assert.deepEqual(terminalCommand({ conversation: 'c1', claudeSessionId: 'cs1', cwd: '/w' }, { platform: p, exists })?.args, ['--resume', 'cs1']);
  assert.equal(terminalCommand({ conversation: 'c1', claudeSessionId: 'cs1', cwd: '/w' }, { platform: p, exists: () => false }), undefined);
  // 持つセッションと同じアカウントで端末を開く。
  assert.equal(terminalCommand({ conversation: 'c1', claudeSessionId: 'cs1', cwd: '/w', account: { kind: 'profile', dir: '/acc/1' } }, { platform: p, exists })?.env.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/acc/1');
});

test('起動の環境変数: トークンの変数を外し、選んだアカウントの分だけを足す', () => {
  const env = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'a', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/old', CLAUDE_CONFIG_DIR: '/c' };
  const kept = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c' };
  assert.deepEqual(launchEnv(env), kept);
  assert.deepEqual(launchEnv(env, { kind: 'default' }), kept);
  assert.deepEqual(launchEnv(env, { kind: 'profile', dir: '/acc/1' }), { ...kept, CLAUDE_SECURESTORAGE_CONFIG_DIR: '/acc/1' });
  assert.deepEqual(launchEnv(env, { kind: 'apiKey', key: 'sk' }), { ...kept, ANTHROPIC_API_KEY: 'sk' });
});

test('アカウントを起動に渡し、身元を起動と上限の知らせのついでに聞く', async () => {
  const asked: number[] = [];
  let seenEnv: Options['env'];
  const query: QueryFn = ({ options }) => {
    seenEnv = options.env;
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.8, resetsAt: 1_700_000_000, rateLimitType: 'five_hour' }, uuid: 'r', session_id: 'cs1' } as unknown as SDKMessage;
    };
    const accountInfo = async () => (asked.push(1), { email: 'a@example.com', organization: 'org-1', subscriptionType: 'max', tokenSource: 'secret' });
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined, accountInfo });
  };
  const events: DriverEvent[] = [];
  createDriver({ query, platform, exists }).launch({ conversation: 'c1', claudeSessionId: 'cs1', resume: true, cwd: '/w', account: { kind: 'profile', dir: '/acc/1' } }, (e) => events.push(e));
  await settle();
  assert.equal(seenEnv?.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/acc/1');
  assert.deepEqual(events.find((e) => e.kind === 'rateLimit'), { kind: 'rateLimit', status: 'allowed_warning', utilization: 0.8, resetsAt: 1_700_000_000_000, rateLimitType: 'five_hour', window: 'fiveHour' });
  // 起動のときと上限の知らせのときの 2 回。exit の後に届いた答えは流さない。
  assert.equal(asked.length, 2);
  assert.deepEqual(events.find((e) => e.kind === 'identity'), { kind: 'identity', email: 'a@example.com', organization: 'org-1', plan: 'max' });
});

test('コマンドの一覧は、起動のついでに聞いた分と、途中で届いた commands_changed の両方を流す', async () => {
  const row = (name: string, argumentHint = '') => ({ name, description: `${name} の説明`, argumentHint });
  let told: () => void = () => undefined;
  const first = new Promise<void>((r) => (told = r));
  const query: QueryFn = () => {
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      await first;
      yield { type: 'system', subtype: 'commands_changed', commands: [row('compact'), { ...row('usage'), aliases: ['cost'] }] } as unknown as SDKMessage;
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: noRewind, close: () => undefined, supportedCommands: async () => [row('compact', '<指示>')] });
  };
  const events: DriverEvent[] = [];
  const ended = new Promise<void>((r) => createDriver({ query, platform, exists }).launch(launchArgs, (e) => (events.push(e), e.kind === 'commands' && told(), e.kind === 'exit' && r())));
  await ended;
  assert.deepEqual(events.filter((e) => e.kind === 'commands'), [
    { kind: 'commands', commands: [{ name: 'compact', description: 'compact の説明', argumentHint: '<指示>' }] },
    { kind: 'commands', commands: [{ name: 'compact', description: 'compact の説明' }, { name: 'usage', description: 'usage の説明', aliases: ['cost'] }] },
  ]);
});

test('モデルの切り替えは setModel へそのまま渡し、省くと既定に戻す', async () => {
  const got: (string | undefined)[] = [];
  const query: QueryFn = (p) => Object.assign(fakeQuery().query(p), { setModel: async (m?: string) => void got.push(m) });
  const proc = createDriver({ query, platform, exists }).launch(launchArgs, () => undefined);
  await proc.setModel('sonnet');
  await proc.setModel();
  assert.deepEqual(got, ['sonnet', undefined]);
});

test('添付は画像と文書の block にして本文の前に置き、返ってきた発言と同じ項目の形になる', async () => {
  const { query, seen } = fakeQuery();
  const events: DriverEvent[] = [];
  const answered = new Promise<void>((r) => {
    const proc = createDriver({ query, platform, exists }).launch(launchArgs, (e) => (events.push(e), e.kind === 'result' && r()));
    const attachments = [
      { name: 'a.png', mediaType: 'image/png', data: 'AA==' },
      { name: 'メモ.txt', mediaType: 'text/plain', data: Buffer.from('あ').toString('base64') },
      { name: 'b.pdf', mediaType: 'application/pdf', data: 'BB==' },
    ];
    proc.send({ uuid: 'u-1', text: '見て', attachments });
  });
  await answered;
  assert.deepEqual(seen.inputs[0].message.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } },
    { type: 'document', title: 'メモ.txt', source: { type: 'text', media_type: 'text/plain', data: 'あ' } },
    { type: 'document', title: 'b.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'BB==' } },
    { type: 'text', text: '見て' },
  ]);
  const said = events.flatMap((e) => (e.kind === 'item' && e.item.kind === 'user' ? [e.item] : []))[0];
  assert.deepEqual(said?.parts, [
    { type: 'attachment', mediaType: 'image/png' },
    { type: 'attachment', mediaType: 'text/plain', name: 'メモ.txt' },
    { type: 'attachment', mediaType: 'application/pdf', name: 'b.pdf' },
    { type: 'text', text: '見て' },
  ]);
  assert.deepEqual(sentParts('', [{ name: 'a.png', mediaType: 'image/png', data: 'AA==' }]), [{ type: 'attachment', mediaType: 'image/png' }]);
});

test('loginCommand: 引数の無い claude を、アカウントの置き場所だけを足した環境で開く。会話の id は渡さない', () => {
  const p: PlatformEnv = { os: 'linux', env: { PATH: '/bin', ANTHROPIC_API_KEY: 'x' }, home: '/h' };
  const cmd = loginCommand({ kind: 'profile', dir: '/acc/1' }, { platform: p, exists: () => true });
  assert.deepEqual([cmd?.args, cmd?.cwd, cmd?.env.CLAUDE_SECURESTORAGE_CONFIG_DIR, cmd?.env.ANTHROPIC_API_KEY, cmd?.env.DURUN_OS_CONVERSATION], [[], '/h', '/acc/1', undefined, undefined]);
  assert.equal(loginCommand({ kind: 'default' }, { platform: p, exists: () => false }), undefined);
});

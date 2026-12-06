import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DriverEvent } from '@durun-os/claude-link/driver';
import type { HookEvent } from '@durun-os/sdk/sessions';
import { createHooks } from '../src/hooks.ts';

const GRACE = 1000;

const setup = () => {
  const clock = { t: 0 };
  const hooks = createHooks({ now: () => clock.t, graceMs: GRACE, setTimer: () => ({}), clearTimer: () => undefined });
  const changed: string[] = [];
  hooks.bindChange((id) => void changed.push(id));
  hooks.begin('c1');
  const cb = (name: string, extra: Record<string, unknown> = {}): DriverEvent => ({ kind: 'hook', name, at: clock.t, from: 'callback', payload: extra });
  const userItem = (id: string): DriverEvent => ({ kind: 'item', item: { id, kind: 'user', at: 0, parts: [{ type: 'text', text: 'こんにちは' }] } });
  return { clock, hooks, changed, cb, userItem };
};

test('発言の行があるのに UserPromptSubmit が来なければ、期限の後に欠落として出る', () => {
  const { clock, hooks, userItem } = setup();
  hooks.feed('c1', userItem('u1'));
  assert.equal(hooks.health('c1').state, 'ok');
  clock.t = GRACE;
  const h = hooks.health('c1');
  assert.equal(h.state, 'silent');
  assert.deepEqual(h.byEvent.UserPromptSubmit, { expected: 1, received: 0, failed: 0 });
});

test('欠落は期限の後の次の事実で、一覧を流し直す口へ知らせる', () => {
  const { clock, hooks, changed, userItem } = setup();
  hooks.feed('c1', userItem('u1'));
  assert.deepEqual(changed, []);
  clock.t = GRACE;
  hooks.feed('c1', { kind: 'result', ok: true });
  assert.deepEqual(changed, ['c1']);
});

test('一部だけ届かないときは degraded、届いた分は数に入る', () => {
  const { clock, hooks, cb, userItem } = setup();
  hooks.feed('c1', userItem('u1'));
  hooks.feed('c1', cb('UserPromptSubmit'));
  hooks.feed('c1', { kind: 'result', ok: true });
  clock.t = GRACE;
  const h = hooks.health('c1');
  assert.equal(h.state, 'degraded');
  assert.equal(h.byEvent.UserPromptSubmit.received, 1);
  assert.equal(h.byEvent.Stop.expected, 1);
});

test('フックが事実より先に届いても、1 対 1 で照合される', () => {
  const { clock, hooks, cb } = setup();
  hooks.feed('c1', cb('PreToolUse', { tool_name: 'Read' }));
  const parts = [{ type: 'toolUse' as const, id: 't1', name: 'Read', input: {} }];
  hooks.feed('c1', { kind: 'item', item: { id: 'a1', kind: 'assistant', at: 0, draft: true, parts } });
  hooks.feed('c1', { kind: 'item', item: { id: 'a1', kind: 'assistant', at: 0, parts } });
  clock.t = GRACE * 2;
  assert.equal(hooks.health('c1').state, 'ok');
  assert.deepEqual(hooks.health('c1').byEvent.PreToolUse, { expected: 1, received: 1, failed: 0, lastAt: 0 });
});

test('サブエージェントのフックは本体の届いた数に入れない', () => {
  const { clock, hooks, cb, userItem } = setup();
  hooks.feed('c1', userItem('u1'));
  hooks.feed('c1', cb('UserPromptSubmit', { agentId: 'sub' }));
  clock.t = GRACE;
  assert.equal(hooks.health('c1').byEvent.UserPromptSubmit.received, 0);
});

test('利用者のフックの失敗と時間切れを failed と lastError に数える', () => {
  const { hooks, changed } = setup();
  const response = (outcome: 'success' | 'error' | 'cancelled', exitCode?: number, stderr?: string): DriverEvent => ({
    kind: 'hook',
    name: 'PostToolUse',
    at: 5,
    from: 'stream',
    payload: { phase: 'response', hookId: 'h', hookName: 'lint', outcome, ...(exitCode === undefined ? {} : { exitCode }), ...(stderr ? { stderr } : {}) },
  });
  hooks.feed('c1', response('success', 0));
  assert.equal(hooks.health('c1').byEvent.PostToolUse, undefined);
  hooks.feed('c1', response('error', 2, 'lint failed'));
  assert.equal(hooks.health('c1').byEvent.PostToolUse.lastError, 'lint: error (lint failed)');
  hooks.feed('c1', response('cancelled'));
  const h = hooks.health('c1');
  assert.equal(h.byEvent.PostToolUse.failed, 2);
  assert.equal(h.byEvent.PostToolUse.lastError, 'lint: cancelled');
  assert.equal(h.state, 'degraded');
  assert.ok(changed.length >= 1);
});

test('compact と clear の後に届く、id が同じ init は起動に数えない', () => {
  const { hooks } = setup();
  const init = (id: string): DriverEvent => ({ kind: 'init', claudeSessionId: id });
  hooks.feed('c1', init('s1'));
  hooks.feed('c1', init('s1'));
  hooks.feed('c1', { kind: 'compact' });
  hooks.feed('c1', init('s1'));
  assert.equal(hooks.health('c1').byEvent.SessionStart.expected, 1);
  assert.equal(hooks.health('c1').byEvent.PreCompact.expected, 1);
  hooks.feed('c1', init('s2'));
  assert.equal(hooks.health('c1').byEvent.SessionStart.expected, 2);
});

test('プロセスが終わると確かめようのない分は数から外す。起動前の会話は off', () => {
  const { hooks, userItem } = setup();
  assert.equal(hooks.health('none').state, 'off');
  hooks.feed('c1', userItem('u1'));
  hooks.feed('c1', { kind: 'exit' });
  assert.equal(hooks.health('c1').byEvent.UserPromptSubmit.expected, 0);
});

test('on で種類ごと、または * で全部のフックを受ける。受け手の失敗は数えを止めない', () => {
  const { hooks, cb } = setup();
  const got: HookEvent[] = [];
  hooks.on('Stop', (e) => void got.push(e));
  hooks.on('*', () => {
    throw new Error('受け手の失敗');
  });
  hooks.feed('c1', cb('Stop'));
  hooks.feed('c1', cb('PreToolUse'));
  assert.equal(got.length, 1);
  assert.equal(got[0].from, 'callback');
  assert.equal(hooks.health('c1').byEvent.PreToolUse.received, 1);
});

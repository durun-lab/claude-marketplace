import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Conversation } from '@durun-os/sdk';
import { applyAccounts, identityText, loginText, nameProblem, nextStep, removedText, removeLines, usageText, usersOf, whyNotRemove } from '../src/accountsModel.ts';

const def: Account = { id: 'default', label: '既定', kind: 'default' };
const work: Account = { id: 'p1', label: '仕事', kind: 'profile', group: 'work', login: 'needed' };
const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({ id, account: 'p1', ...over }) as Conversation;

test('変わったアカウントは元の位置で置き換える', () => {
  assert.deepEqual(applyAccounts([def, work], { upsert: [{ ...def, identity: { seenAt: 1 } }], remove: [] }).map((a) => a.id), ['default', 'p1']);
  assert.deepEqual(applyAccounts([def, work], { upsert: [], remove: ['p1'] }), [def]);
});

test('使っている会話は、引き継ぎ済みを除き、一覧の外のものを分けて数える', () => {
  const next = conv('c', { origin: { conversation: 'a', at: '', kind: 'handover' } });
  assert.deepEqual(usersOf([conv('a'), next, conv('b', { place: 'archive' }), conv('d', { account: 'default' })], 'p1'), { active: 1, away: 1 });
});

test('ログインの様子は、確かめた分だけを言い切る', () => {
  assert.deepEqual([work, { ...work, login: 'open' as const }, { ...work, login: 'unchecked' as const }].map(loginText), ['未ログイン', 'ログインの途中', '未確認']);
  const { login: _login, ...seen } = { ...work, identity: { email: 'a@example.com', plan: 'max', seenAt: 1 } };
  assert.equal(loginText(seen), '確認済み');
  assert.equal(identityText(seen), 'a@example.com max');
  assert.equal(loginText(def), '未確認');
  assert.match(nextStep(work), /\/login/);
});

test('使用量は、枠が明けた値を出さない', () => {
  const usage = { fiveHour: { utilization: 0.4, resetsAt: 100, seenAt: 1 }, sevenDay: { reached: true as const, seenAt: 1 } };
  assert.equal(usageText({ ...work, usage }, 50), '5 時間 40%、7 日 上限');
  assert.equal(usageText({ ...work, usage }, 100), '7 日 上限');
  assert.equal(usageText(work, 1), '—');
});

test('外せない理由と、外すと起きること', () => {
  assert.match(whyNotRemove(def, 0) ?? '', /既定/);
  assert.match(whyNotRemove(work, 2) ?? '', /2 件/);
  assert.match(whyNotRemove({ ...work, login: 'open' }, 0) ?? '', /端末/);
  assert.equal(whyNotRemove(work, 0), undefined);
  assert.equal(removeLines(work, 0).length, 1);
  assert.match(removeLines({ ...work, login: 'unchecked' }, 3).join(), /\/logout.*3 件/);
  assert.match(removedText(work, true), /accounts\/p1/);
  assert.doesNotMatch(removedText(work, false), /accounts/);
});

test('同じ名前は足せない', () => {
  assert.match(nameProblem(' 仕事 ', [def, work]) ?? '', /同じ名前/);
  assert.equal(nameProblem('', [def, work]), undefined);
});

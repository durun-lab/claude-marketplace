import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Conversation } from '@durun-os/sdk';
import { afterSwitch, continueLines, identityText, identityView, notReady, switchLine, targetOptions } from '../src/identityModel.ts';

const conv = { id: 'c', account: 'default' } as Conversation;
const account = (id: string, label: string, email?: string): Account => ({ id, label, kind: 'profile', ...(email ? { identity: { email, organization: 'o1', seenAt: 1 } } : {}) });
const accounts = [account('default', '既定', 'a@example.com'), account('p1', '仕事', 'w@example.com')];
const seen = { email: 'b@example.com', organization: 'o2', plan: 'pro' };

test('身元はメールとプランで出し、メールが同じか無いときだけ組織を添える', () => {
  assert.equal(identityText(seen, { email: 'a@example.com' }), 'b@example.com pro');
  assert.equal(identityText({ email: 'A@example.com', organization: 'o2' }, { email: 'a@example.com', organization: 'o1' }), 'A@example.com 組織 o2');
  assert.equal(identityText({ organization: 'o2' }, { email: 'a@example.com' }), '組織 o2');
  assert.equal(identityText(undefined, seen), '分からない');
  assert.equal(identityText({}, seen), '分からない');
});

test('続けると起きることに、送り先の身元と、待たせている送信の件数と、覚え直す身元を書く', () => {
  const v = identityView(conv, seen, accounts);
  assert.deepEqual([v.account, v.known, v.seen, v.settled], ['既定', 'a@example.com', 'b@example.com pro', false]);
  const lines = continueLines(v, 2);
  assert.match(lines[0], /送信 2 件を、b@example.com pro のアカウントへ/);
  assert.match(lines[1], /「既定」の身元を、a@example.com から b@example.com pro に/);
  assert.match(continueLines(v, 0)[0], /次の送信を/);
});

test('ほかの会話で確かめた後なら、覚え直すとは書かない', () => {
  const v = identityView(conv, seen, [{ ...accounts[0], identity: { ...seen, seenAt: 2 } }]);
  assert.equal(v.settled, true);
  assert.equal(v.known, v.seen);
  assert.equal(continueLines(v, 1).length, 1);
});

test('替える先は今のアカウントを除き、初めは選ばれていない', () => {
  assert.deepEqual(targetOptions(conv, accounts), [{ value: '', label: '選んでください' }, { value: 'p1', label: '仕事' }]);
  assert.deepEqual(targetOptions(conv, accounts.slice(0, 1)), [{ value: '', label: 'ほかのアカウントはありません' }]);
  assert.match(switchLine(accounts[1], 1), /1 件を、アカウント「仕事」（身元 w@example.com/);
});

test('替える先の区分とログインの様子を選択肢に添え、まだ使えなければ訳を出す', () => {
  const p = account('p1', '仕事');
  assert.deepEqual(targetOptions(conv, [{ ...p, group: 'work', login: 'needed' }])[1], { value: 'p1', label: '仕事（work） 未ログイン' });
  assert.match(notReady({ ...p, login: 'needed' }) ?? '', /ログインしていません/);
  assert.match(notReady({ ...p, login: 'open' }) ?? '', /途中/);
  assert.equal(notReady({ ...p, login: 'unchecked' }), undefined);
  assert.match(afterSwitch(0), /次の送信から/);
  assert.match(afterSwitch(2), /すぐ/);
});

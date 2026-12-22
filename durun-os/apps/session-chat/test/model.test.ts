import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Can, Conversation, Delivery, Item, Sender } from '@durun-os/sdk';
import { accountLabel, answerOf, applyAccounts, applyDelivery, applyHistory, collectAnswers, conversationModel, emptyChoice, followHandover, heldOf, holdReasons, hookDetail, inputSummary, lostEdit, MODEL_OTHER, modelChoice, prependOlder, retryOf, senderLabel, startOptions, textOfItem, togglePick, unseenItems, waitingKey, whyNot, whyNotRewind } from '../src/model.ts';

test('起動の項目は、空と既定の値を渡さない', () => {
  assert.deepEqual(startOptions({ cwd: ' /w ', model: '', permissionMode: 'default', account: 'default' }), { cwd: '/w' });
  assert.deepEqual(startOptions({ cwd: '/w', model: ' opus ', permissionMode: 'plan', account: 'work' }), { cwd: '/w', model: 'opus', permissionMode: 'plan', account: 'work' });
});

test('モデルの選び欄は、別名ならその名前、ほかの名前なら「その他」', () => {
  assert.equal(modelChoice(''), '');
  assert.equal(modelChoice('sonnet'), 'sonnet');
  assert.equal(modelChoice('claude-opus-4-1'), MODEL_OTHER);
});

test('会話のモデル: 既定なら実際のモデル名を添え、別名に無いモデル名は項目に足す', () => {
  const of = (model?: Conversation['model']) => conversationModel({ model } as Conversation);
  assert.equal(of().value, '');
  assert.equal(of().options[0].label, '既定');
  assert.equal(of({ used: 'claude-opus-x' }).options[0].label, '既定（opus-x）');
  assert.equal(of({ picked: 'opus', used: 'claude-opus-x' }).options[0].label, '既定');
  assert.equal(of({ picked: 'opus', used: 'claude-opus-x' }).detail, '最後のターンのモデル: claude-opus-x');
  const custom = of({ picked: 'claude-old-1' });
  assert.equal(custom.value, 'claude-old-1');
  assert.ok(custom.options.some((o) => o.value === 'claude-old-1'));
});

const item = (seq: number, extra: Partial<Item> = {}): Item => ({ id: `i${seq}`, seq, kind: 'assistant', at: seq, parts: [], ...extra });

test('書き途中は同じ id の update で確定に置き換わる', () => {
  const next = applyHistory([item(0), item(1, { draft: true })], { update: [item(1)] });
  assert.equal(next.length, 2);
  assert.equal(next[1].draft, undefined);
});

test('古い分は前に足し、すでにある id は今の中身を残す', () => {
  const next = prependOlder([item(2, { draft: true }), item(3)], [item(0), item(1), item(2)]);
  assert.deepEqual(next.map((i) => i.seq), [0, 1, 2, 3]);
  assert.equal(next[2].draft, true);
});

test('できない操作は理由を返し、できる操作は undefined', () => {
  const can = { send: true, answer: { no: '待っているものがありません' } } as unknown as Can;
  const c = { can } as Conversation;
  assert.equal(whyNot(c, 'send'), undefined);
  assert.equal(whyNot(c, 'answer'), '待っているものがありません');
});

test('入力は 1 行にして長ければ切る', () => {
  assert.equal(inputSummary({ a: 1 }), '{"a":1}');
  assert.equal(inputSummary('x'.repeat(200)).length, 81);
  assert.equal(inputSummary({ command: 'a\u202Eb' }), '{"command":"a\\u202Eb"}');
});

test('フックの詳細は種類ごとに来た数と来るはずだった数を並べる', () => {
  assert.equal(hookDetail({ state: 'degraded', byEvent: { Stop: { expected: 3, received: 2, failed: 1 } } }), 'Stop 2/3（失敗 1）');
});

test('見出しのアカウント: ラベルと区分、上限の状態を出し、身元が無ければ分からない', () => {
  const work: Account = { id: 'p1', label: '仕事', kind: 'profile', group: 'work', limit: { state: 'warning', utilization: 0.82, seenAt: 1 }, identity: { email: 'a@x.com', plan: 'max', seenAt: 1 } };
  assert.deepEqual(accountLabel({ account: 'p1' } as Conversation, [work]), { text: '仕事（work） 上限が近い 82%', detail: '身元 a@x.com max' });
  assert.deepEqual(accountLabel({ account: 'default' } as Conversation, [{ id: 'default', label: '既定', kind: 'default' }]), { text: '既定', detail: '身元 分からない' });
  assert.deepEqual(accountLabel({ account: 'default' } as Conversation, []), { text: '既定', detail: '身元 分からない' });
});

test('見出しのアカウント: utilization は 1 が上限の小数で、超えた分も百分率にする', () => {
  const text = (utilization: number) => accountLabel({ account: 'p' } as Conversation, [{ id: 'p', label: 'a', kind: 'profile', limit: { state: 'reached', utilization, seenAt: 1 } }]).text;
  assert.equal(text(1), 'a 上限 100%');
  assert.equal(text(1.04), 'a 上限 104%');
});

test('アカウントの差分は同じ id を置き換え、消えたものを除く', () => {
  const a = (id: string, label = id): Account => ({ id, label, kind: 'profile' });
  assert.deepEqual(applyAccounts([a('x'), a('y')], { upsert: [a('y', 'Y')], remove: ['x'] }), [a('y', 'Y')]);
  assert.deepEqual(applyAccounts([a('x'), a('y')], { upsert: [a('x', 'X'), a('z')], remove: [] }), [a('x', 'X'), a('y'), a('z')]);
});

test('質問の答え: 単一選択は置き換え、複数選択は入れ替え、「その他」は ", " でつなぐ', () => {
  const single = togglePick(togglePick(emptyChoice, '赤', false), '青', false);
  assert.equal(answerOf(single), '青');
  const multi = togglePick(togglePick(togglePick(emptyChoice, 'a', true), 'b', true), 'a', true);
  assert.equal(answerOf(multi), 'b');
  assert.equal(answerOf({ picked: ['a', 'b'], other: ' 緑 ' }), 'a, b, 緑');
  assert.equal(answerOf(togglePick({ picked: [], other: '緑' }, '赤', false)), '赤');
});

test('答えの表は質問の文がキー。1 問でも空なら返さない', () => {
  const qs = [{ question: '色は？' }, { question: '数は？', multiSelect: true }];
  assert.equal(collectAnswers(qs, [{ picked: ['赤'], other: '' }, emptyChoice]), undefined);
  assert.deepEqual(collectAnswers(qs, [{ picked: ['赤'], other: '' }, { picked: ['1', '2'], other: '' }]), { '色は？': '赤', '数は？': '1, 2' });
  assert.equal(collectAnswers([], []), undefined);
});

test('引き継ぐ前から出していた葉は今の会話まで替わり、引き継いだ後に開いた葉は替わらない', () => {
  const c = (id: string, from?: string, kind: 'handover' | 'fork' = 'handover') => ({ id, ...(from ? { origin: { conversation: from, at: '', kind } } : {}) }) as Conversation;
  assert.deepEqual(followHandover([], 'a', undefined), { live: undefined });
  assert.deepEqual(followHandover([c('a'), c('f', 'a', 'fork')], 'a', undefined), { live: 'a' });
  const list = [c('c', 'b'), c('b', 'a'), c('a')];
  assert.deepEqual(followHandover(list, 'a', 'a'), { live: 'c', show: c('c', 'b') });
  assert.deepEqual(followHandover(list, 'a', undefined), { live: undefined });
  assert.deepEqual(followHandover(list, 'a', 'c'), { live: 'c' });
});

test('rewind の行き先は、会話の可否、クリアより前、最初の発言の順に断る', () => {
  const user = (seq: number): Item => item(seq, { kind: 'user' });
  const can = (rewind: Can['rewind']) => ({ can: { rewind } as Can }) as Conversation;
  const items = [user(0), item(1), user(2), item(3, { kind: 'clear' }), user(4), item(5), user(6)];
  const why = (at: number, hasMore = false, c = can(true)) => whyNotRewind(c, { items, hasMore, item: items[at] as Item });
  assert.equal(why(6), undefined);
  assert.equal(why(4), '最初の発言より前には戻せません', 'クリアの直後は、その会話ログの最初の発言');
  assert.equal(why(2), 'クリアより前の発言には戻せません');
  assert.equal(why(6, false, can({ no: '動いています' })), '動いています');
  assert.equal(whyNotRewind(can({ no: '動いています' })), '動いています');
  // 前の項目がまだ読まれていなければ、最初の発言とは言い切らない。
  const one = { items: [user(9)], item: user(9) };
  assert.equal(whyNotRewind(can(true), { ...one, hasMore: true }), undefined);
  assert.equal(whyNotRewind(can(true), { ...one, hasMore: false }), '最初の発言より前には戻せません');
});

test('戻した発言の本文は送信欄に入り、書きかけは後ろに残る', () => {
  const said = item(0, { kind: 'user', parts: [{ type: 'text', text: 'あ' }, { type: 'attachment', mediaType: 'image/png' }, { type: 'text', text: 'い' }] });
  assert.equal(textOfItem(said), 'あ\nい');
});

const held = (clientId: string, sender: Sender, cancel: true | { no: string } = true): Delivery => ({ clientId, state: 'held', reason: '待ち', unsent: { text: clientId, sender, can: { edit: true, cancel } } });

test('待たせている送信は届く順（引き継ぎの最初の発言、人間、ほか）に並べ、流れたものは外す', () => {
  const agent = held('a', { kind: 'agent', id: 'c1' });
  let all = [agent, held('h1', { kind: 'human' }), held('h2', { kind: 'human' }), held('first', { kind: 'app' }, { no: '取り消せません' })];
  assert.deepEqual(heldOf(all).map((d) => d.clientId), ['first', 'h1', 'h2', 'a']);
  assert.equal(holdReasons(heldOf(all)), '待ち');
  all = applyDelivery(all, { clientId: 'h1', state: 'writing' });
  assert.deepEqual(heldOf(all).map((d) => d.clientId), ['first', 'h2', 'a']);
  assert.deepEqual(applyDelivery(all, { clientId: 'new', state: 'queued' }).map((d) => d.clientId), ['a', 'h1', 'h2', 'first', 'new']);
});

test('直している送信が先に届いたか取り消されたら、訳を出す', () => {
  const all: Delivery[] = [held('h', { kind: 'human' }), { clientId: 'sent', state: 'writing' }, { clientId: 'gone', state: 'cancelled' }];
  assert.equal(lostEdit(all, 'h'), undefined);
  assert.equal(lostEdit(all, 'sent'), '待ちが済み、直す前の本文を送りました');
  assert.equal(lostEdit(all, 'gone'), 'この送信は取り消されました');
});

test('送り手がエージェントなら、一覧にある会話の題名を添える', () => {
  const list = [{ id: 'c1', title: '設計' }] as Conversation[];
  assert.equal(senderLabel({ kind: 'agent', id: 'c1' }, list), 'エージェント（設計）');
  assert.equal(senderLabel({ kind: 'agent', id: 'x' }, list), 'エージェント');
  assert.equal(senderLabel({ kind: 'human' }, list), 'あなた');
});

test('届かなかった送信は、人間の本文だけを送り直す。添付があったものは送信欄で付け直す', () => {
  const human: Sender = { kind: 'human' };
  assert.equal(retryOf({ text: 'x', sender: human }), 'send');
  assert.equal(retryOf({ text: 'x', sender: human, files: ['a.png'] }), 'draft');
  assert.equal(retryOf({ text: ' ', sender: human, files: ['a.png'] }), 'none');
  assert.equal(retryOf({ text: 'x', sender: { kind: 'agent', id: 'c2' } }), 'none');
});

test('待たせている送信と届かなかった送信の項目は、片付けた後も履歴に出さない', () => {
  const all: Delivery[] = [
    { clientId: 'a', state: 'failed', item: 'i1' },
    { clientId: 'b', state: 'recorded', item: 'i2' },
    { clientId: 'c', state: 'held', item: 'i3', unsent: { text: 'x', sender: { kind: 'human' }, can: { edit: true, cancel: true } } },
  ];
  assert.deepEqual([...unseenItems(all)].sort(), ['i1', 'i3']);
});

test('履歴の下の欄に並ぶものが増減するか順が変わると、鍵が変わる。待たせている本文の直しでは変わらない', () => {
  const c = (over: Partial<Conversation> = {}): Conversation => ({ pending: [{ id: 'p1', kind: 'permission', tool: 'Bash', input: {} }, { id: 'p2', kind: 'permission', tool: 'Bash', input: {} }], ...over }) as Conversation;
  const waiting = held('h', { kind: 'human' });
  const failed: Delivery = { clientId: 'f', state: 'failed', failed: { text: 'x', sender: { kind: 'human' } } };
  const base = waitingKey(c(), [waiting]);
  assert.equal(waitingKey(c({ title: '別の題名' }), [{ ...waiting, reason: '別の訳' }]), base);
  const others = [
    waitingKey(c({ pending: c().pending.slice(1) }), [waiting]),
    waitingKey(c({ pending: [...c().pending].reverse() }), [waiting]),
    waitingKey(c({ unverifiedIdentity: {} as NonNullable<Conversation['unverifiedIdentity']> }), [waiting]),
    waitingKey(c(), []),
    waitingKey(c(), [waiting, failed]),
  ];
  for (const other of others) assert.notEqual(other, base);
});

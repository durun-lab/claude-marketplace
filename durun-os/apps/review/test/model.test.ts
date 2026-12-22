import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, ReviewRequest } from '@durun-os/sdk';
import { afterSent, anchorOf, applyRequests, approveBlock, approveMessage, comparable, compareTarget, defaultCompare, followRequest, isCompare, isRange, migrateState, pickable, type ReviewComment, reviewMessage, type ReviewState, sendable, startAdd } from '../src/model.ts';

const c = (path: string, line: number, body: string, side: 'old' | 'new' = 'new', text = 'const x = 1;'): ReviewComment => ({ id: `${path}${line}${side}`, path, side, line, text, body });

test('指摘はファイル名と行番号の順に並べ、書いたときの行を引用で添えて 1 通にする', () => {
  const text = reviewMessage([c('src/b.ts', 3, '名前を直す'), c('src/a.ts', 12, '消さないで', 'old', '  keep();'), c('src/a.ts', 2, '1 行目\n2 行目')], { base: 'head', baseLabel: 'HEAD', summary: ' 全体に良い ' });
  assert.equal(
    text,
    [
      '差分のレビューです（比べた相手: HEAD）。指摘 3 件に対応してください。',
      '全体: 全体に良い',
      '1. src/a.ts:2\n   > const x = 1;\n   1 行目\n   2 行目',
      '2. src/a.ts:12（消した行。比べた相手の行番号）\n   > keep();\n   消さないで',
      '3. src/b.ts:3\n   > const x = 1;\n   名前を直す',
    ].join('\n\n'),
  );
});

test('全体のひとことが空なら、その段を出さない。空の行は空と書く', () => {
  const text = reviewMessage([c('a', 1, 'x', 'new', '   ')], { base: 'branch', baseLabel: 'origin/main との分岐点', summary: '  ' });
  assert.equal(text, '差分のレビューです（比べた相手: origin/main との分岐点）。指摘 1 件に対応してください。\n\n1. a:1\n   >（空の行）\n   x');
});

test('本文の空の指摘は送らない', () => {
  assert.deepEqual(sendable([c('a', 1, ' '), c('a', 2, 'ok')]).map((x) => x.line), [2]);
});

test('消した行は比べた相手の行番号、ほかは作業ツリーの行番号に付ける', () => {
  assert.deepEqual(anchorOf({ kind: 'del', text: '', old: 4 }), { side: 'old', line: 4 });
  assert.deepEqual(anchorOf({ kind: 'add', text: '', new: 5 }), { side: 'new', line: 5 });
  assert.deepEqual(anchorOf({ kind: 'context', text: '', old: 3, new: 6 }), { side: 'new', line: 6 });
});

test('書きかけの指摘は、同じ行をもう一度押しても消えず、直している途中の指摘とも別に持つ', () => {
  const at = { path: 'a', side: 'new' as const, line: 3, text: 'x' };
  const fix = { ...c('b', 1, '直し'), id: 'k' };
  const w = { add: { ...at, body: '書きかけ' }, fix };
  assert.equal(startAdd(w, at), w);
  assert.deepEqual(startAdd(w, { ...at, line: 4 }), { add: { ...at, line: 4, body: '' }, fix });
});

test('選び欄には、アーカイブ・ゴミ箱・引き継ぎ済みの会話を出さない。分岐の元の会話は出す', () => {
  const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({ id, ...extra }) as Conversation;
  const from = (conversation: string, kind: 'handover' | 'fork') => ({ origin: { conversation, at: '', kind } }) as Partial<Conversation>;
  const list = [conv('a'), conv('b', { place: 'archive' }), conv('c', { place: 'trash' }), conv('old'), conv('new', from('old', 'handover')), conv('f', from('a', 'fork'))];
  assert.deepEqual(pickable(list).map((x) => x.id), ['a', 'new', 'f']);
});

const RANGE = `${'a'.repeat(40)}..${'b'.repeat(40)}` as const;
const request = (id: string, extra: Partial<ReviewRequest> = {}): ReviewRequest => ({ id, conversation: 'c1', context: 'k', summary: 's', base: RANGE, at: 0, ...extra });

test('頼まれた範囲の答えは、範囲と、行番号がどの版のものかを添える。指摘なしでも 1 通になる', () => {
  const where = { base: RANGE, baseLabel: 'aaaaaaa..bbbbbbb（2 コミット）', requested: true };
  assert.equal(approveMessage(where), '頼まれた差分のレビューです（範囲: aaaaaaa..bbbbbbb（2 コミット）。行番号は範囲の終わりのコミットのもの）。指摘はありません。');
  assert.equal(approveMessage({ base: 'head', baseLabel: 'HEAD', summary: ' 良い ' }), '差分のレビューです（比べた相手: HEAD）。指摘はありません。\n\n全体: 良い');
  assert.match(reviewMessage([c('a', 1, 'x')], where), /^頼まれた差分のレビューです（範囲: .*指摘 1 件に対応してください。/);
});

test('頼みが届くとその範囲に切り替え、書きかけの指摘があれば今の範囲のままにする。同じ頼みでは 2 度切り替えない', () => {
  const s: ReviewState = { target: 'c1', base: 'head', path: 'a', comments: [], summary: '' };
  assert.deepEqual(followRequest(s, request('r1')), { ...s, base: RANGE, path: undefined, request: 'r1' });
  assert.equal(followRequest({ ...s, comments: [c('a', 1, 'x')] }, request('r1')).base, 'head');
  assert.equal(followRequest({ ...s, writings: { add: c('a', 1, '書きかけ') } }, request('r1')).base, 'head');
  const chosen: ReviewState = { ...s, request: 'r1', base: 'branch' };
  assert.equal(followRequest(chosen, request('r1')), chosen);
  assert.equal(followRequest(chosen, undefined), chosen);
});

test('頼みの差分を id ごとに置き換える', () => {
  assert.deepEqual(applyRequests([request('r1'), request('r2')], { upsert: [request('r2', { conversation: 'c2' }), request('r3')], remove: ['r1'] }).map((r) => [r.id, r.conversation]), [['r2', 'c2'], ['r3', 'c1']]);
});

test('比較の欄は、既定のブランチと HEAD から始め、git の参照になりえない値は送らない', () => {
  assert.deepEqual(defaultCompare({ local: ['main', 'x'], remote: ['origin/main'] }), { from: 'origin/main', to: 'HEAD' });
  assert.deepEqual(defaultCompare(undefined), { from: '', to: 'HEAD' });
  for (const ok of ['main', 'origin/feature/x', 'HEAD~2', 'abc1234']) assert.ok(comparable(ok), ok);
  for (const no of ['', '-p', 'a..b', 'a b']) assert.ok(!comparable(no), no);
});

test('比較の選び方は、コミットの id の範囲と分けて扱う', () => {
  const picked = compareTarget({ from: 'main', to: 'origin/x' });
  assert.equal(picked, 'main...origin/x');
  assert.ok(isCompare(picked) && isRange(picked));
  assert.ok(!isCompare('abc..def'));
});

test('版 3 の保存値は比較が無いだけなのでそのまま使い、版 4 の形の違う比較は捨てる', () => {
  const v3: ReviewState = { target: 'c1', base: 'main...feature', compare: { from: 'main', to: 'feature' }, comments: [], summary: '' };
  assert.deepEqual(migrateState(v3, 3), v3);
  assert.equal(migrateState({ ...v3, compare: { from: 1 } }, 3), undefined);
});

test('古い版の保存値は形が合えばそのまま使い、違えば捨てる', () => {
  const v1: ReviewState = { target: 'c1', base: 'head', comments: [c('a', 1, 'x')], summary: '' };
  assert.deepEqual(migrateState(v1, 1), v1);
  const { id: _id, ...add } = c('a', 2, '書きかけ');
  const v2: ReviewState = { ...v1, base: 'abc..def', path: 'a', request: 'r1', writings: { add } };
  assert.deepEqual(migrateState(v2, 2), v2);
  assert.equal(migrateState(v2, 9), undefined);
  // 壊れた値と、ほかのアプリの保存値。
  for (const broken of [undefined, null, 'メモ', { items: [], draft: '' }, { cwd: '/w' }, { ...v1, base: 'x' }, { ...v1, comments: [null] }, { ...v1, comments: [{ ...add }] }, { ...v1, writings: { add: {} } }, { ...v1, summary: 1 }]) {
    assert.equal(migrateState(broken, 2), undefined, JSON.stringify(broken));
  }
});

test('頼まれた範囲の差分が出るまでと、書いた指摘や書きかけがある間は、指摘なしで返せない', () => {
  const ready = { comments: 0, seen: true, shown: true };
  assert.equal(approveBlock(ready), undefined);
  assert.match(approveBlock({ ...ready, seen: false }) ?? '', /まだ出ていません/);
  assert.match(approveBlock({ ...ready, shown: false }) ?? '', /まだ出ていません/);
  assert.match(approveBlock({ ...ready, comments: 1 }) ?? '', /書いた指摘/);
  const at = { path: 'a', side: 'new' as const, line: 1, text: 'x' };
  assert.match(approveBlock({ ...ready, writings: { add: { ...at, body: '書きかけ' } } }) ?? '', /書きかけ/);
  assert.equal(approveBlock({ ...ready, writings: { add: { ...at, body: ' ' } } }), undefined, '開いただけの欄では止めない');
});

test('送り終えたら送った分だけを外し、送る間に足した指摘・直した指摘・ひとことを残す', () => {
  const [a, b, added] = [c('a', 1, '1'), c('a', 2, '2'), c('a', 3, '3')];
  const s: ReviewState = { target: 'c1', base: 'head', comments: [a, { ...b, body: '2 を直した' }, added], summary: 'よい' };
  assert.deepEqual(afterSent(s, { comments: [a, b], summary: 'よい' }), { comments: [{ ...b, body: '2 を直した' }, added], summary: '' });
  assert.equal(afterSent(s, { comments: [], summary: '' }).summary, 'よい');
  assert.deepEqual(afterSent({ ...s, writings: { fix: { ...a, body: '1 の直し' } } }, { comments: [a], summary: '' }).comments[0], a, '直している途中の指摘も残す');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionItem, AttentionList, ContextSummary } from '@durun-os/sdk';
import { ALL, applyContexts, optionsOf, rowsOf, timeText } from '../src/model.ts';

const NOW = new Date(2026, 11, 23, 15, 0).getTime();
const item = (conversation: string, kind: AttentionItem['kind'], at: number, context?: string): AttentionItem => ({ conversation, kind, at, title: conversation, body: '', ...(context ? { context } : {}) });
const context = (id: string, name: string, state: ContextSummary['state'] = 'open'): ContextSummary => ({ id, name, state, conversations: [], progress: { completed: 0, total: 0 }, updatedAt: 0 });
const contexts = [context('k1', '検索'), context('k2', '依存の更新', 'closed'), context('k3', '用の無い仕事')];
const list: AttentionList = {
  needs: [item('返答 1', 'done', NOW, 'k1'), item('答え 1', 'waiting', NOW - 2, 'k2'), item('エラー', 'failed', NOW, 'k1'), item('答え 2', 'waiting', NOW - 1, 'k1')],
  working: [{ conversation: '作業', context: 'k1' }],
};

test('答え待ち、エラー、返答の順に並べ、同じ種類では新しいものを上にする', () => {
  assert.deepEqual(rowsOf(list, contexts, ALL, NOW).map((r) => [r.id, r.kind]), [['答え 2', '答え待ち'], ['答え 1', '答え待ち'], ['エラー', 'エラー'], ['返答 1', '返答']]);
});

test('頼まれたレビューは、エラーと返答の間に並べる', () => {
  const needs = [item('返答', 'done', NOW), item('頼み', 'review', NOW), item('エラー', 'failed', NOW)];
  assert.deepEqual(rowsOf({ needs, working: [] }, contexts, ALL, NOW).map((r) => [r.id, r.kind]), [['エラー', 'エラー'], ['頼み', 'レビュー'], ['返答', '返答']]);
});

test('コンテキストで絞る。閉じたコンテキストの会話も出し、閉じていることを添える', () => {
  assert.deepEqual(rowsOf(list, contexts, 'k2', NOW).map((r) => [r.id, r.context]), [['答え 1', '依存の更新（閉じています）']]);
});

test('選択肢に件数を添える。件数の無いコンテキストは、選んでいるときだけ残す', () => {
  const labels = (selected: string): string[] => optionsOf(list, contexts, selected).map((o) => o.label);
  assert.deepEqual(labels(ALL).sort(), ['すべて（作業中 1・要対応 4）', '依存の更新（閉じています）（作業中 0・要対応 1）', '検索（作業中 1・要対応 3）'].sort());
  assert.ok(labels('k3').includes('用の無い仕事（作業中 0・要対応 0）'));
});

test('今日のものは時刻だけ、前の日のものは日付を付ける', () => {
  assert.equal(timeText(new Date(2026, 11, 23, 9, 5).getTime(), NOW), '09:05');
  assert.equal(timeText(new Date(2026, 11, 22, 9, 5).getTime(), NOW), '12/22 09:05');
});

test('コンテキストの差分を id ごとに置き換える', () => {
  assert.deepEqual(applyContexts(contexts, { upsert: [context('k1', '検索 2')], remove: ['k3'] }).map((c) => c.name), ['依存の更新', '検索 2']);
});

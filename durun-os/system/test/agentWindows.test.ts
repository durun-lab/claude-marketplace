import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeProblem, openProblem } from '../src/agentWindows.ts';
import { defaultDoc } from '../src/layout.ts';
import type { LayoutDoc, LeafNode } from '../src/types.ts';

const who = { conversation: 'c1', context: 'k1' };
const docWith = (leaf: { app: string; by?: string; context?: string }): LayoutDoc => {
  const d = defaultDoc();
  const n: LeafNode = { id: 'notes', kind: 'leaf', app: leaf.app, intent: { action: 'view', type: leaf.app, ...(leaf.context ? { context: leaf.context } : {}) }, ...(leaf.by ? { by: leaf.by } : {}) };
  return { ...d, nodes: { ...d.nodes, notes: n } };
};
const why = (leaf: Parameters<typeof docWith>[0]) => closeProblem(docWith(leaf), 'notes', who);

test('自分が開いた葉と、自分のコンテキストの葉は閉じられる', () => {
  assert.equal(why({ app: 'explorer', by: 'c1' }), undefined, 'アプリがコンテキストを外しても、開いた印で分かる');
  assert.equal(why({ app: 'browser', by: 'c1', context: 'k1' }), undefined);
  assert.equal(why({ app: 'review', by: 'c1', context: 'k1' }), undefined);
  assert.equal(why({ app: 'doc', context: 'k1' }), undefined);
});

test('人間の葉、ほかの会話が開いた葉、ほかのコンテキストの葉は閉じられない', () => {
  assert.match(why({ app: 'notes' }) ?? '', /自分が開いた葉と/);
  assert.match(why({ app: 'explorer', by: 'c2' }) ?? '', /自分が開いた葉と/);
  assert.match(why({ app: 'doc', context: 'k2' }) ?? '', /自分が開いた葉と/);
});

test('人間の入力が失われる葉は、自分のコンテキストでも閉じられない', () => {
  assert.match(why({ app: 'session-chat', by: 'c1', context: 'k1' }) ?? '', /書きかけ/);
  assert.match(why({ app: 'terminal', context: 'k1' }) ?? '', /書きかけ/);
  assert.match(why({ app: 'browser', context: 'k1' }) ?? '', /ページへの入力/);
  assert.match(why({ app: 'review', context: 'k1' }) ?? '', /書きかけの指摘/);
});

test('無い id と枝の id は断る', () => {
  assert.match(closeProblem(defaultDoc(), 'zzz', who) ?? '', /ありません/);
  assert.match(closeProblem(defaultDoc(), 'work', who) ?? '', /ありません/);
});

test('キーの送り先を取る端末だけは開けない', () => {
  assert.match(openProblem('terminal') ?? '', /開けません/);
  assert.equal(openProblem('notes'), undefined);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextSummary } from '@durun-os/sdk';
import { followContextNames } from '../src/contexts.ts';
import { reduce, UNDOABLE, validate } from '../src/layout.ts';
import { flashBeyond, hasConversation, taskOrder, windowContext } from '../src/taskbar.ts';
import type { ContainerNode, FreeProps, LayoutDoc, LayoutNode } from '../src/types.ts';

const leaf = (id: string, context?: string, app = 'doc'): LayoutNode => ({ id, kind: 'leaf', app, intent: { action: 'view', type: app, ...(context ? { context } : {}) } });

/** 根の子は ids の順で、重なりも同じ順（末尾が手前）。 */
const desk = (nodes: LayoutNode[], ids: string[], extra: Partial<FreeProps> = {}): LayoutDoc => {
  const root: ContainerNode = { id: 'r', kind: 'container', layout: 'free', children: ids, props: { rects: Object.fromEntries(ids.map((c) => [c, { x: 0, y: 0, width: 300, height: 200 }])), order: ids, ...extra } };
  const d: LayoutDoc = {
    version: 2,
    windows: [{ bounds: { x: 0, y: 0, width: 1000, height: 800 }, workspace: 'w1' }],
    workspaces: [{ id: 'w1', name: '1', rootId: 'r' }],
    nodes: Object.fromEntries([root, ...nodes].map((n) => [n.id, n])),
  };
  assert.equal(validate(d), undefined);
  return d;
};
const props = (d: LayoutDoc): FreeProps => (d.nodes.r as ContainerNode).props as FreeProps;
const raise = (d: LayoutDoc, child: string, group = true): LayoutDoc => reduce(d, { type: 'raise', parent: 'r', child, group }, () => 'new');

const mixed = (extra: Partial<FreeProps> = {}): LayoutDoc => desk([leaf('a', 'k'), leaf('memo'), leaf('b', 'j'), leaf('c', 'k'), leaf('d', 'j')], ['a', 'memo', 'b', 'c', 'd'], extra);

test('同じコンテキストの窓は、最初に現れた窓の隣に寄せる', () => {
  assert.deepEqual(taskOrder(mixed(), ['a', 'memo', 'b', 'c', 'd']), ['a', 'c', 'memo', 'b', 'd']);
});

test('窓のコンテキストは、会話の葉のものを先に採る', () => {
  const split: ContainerNode = { id: 's', kind: 'container', layout: 'split', children: ['x', 'chat'], props: { dir: 'row', ratios: [0.5, 0.5] } };
  const d = desk([split, leaf('x', 'j'), leaf('chat', 'k', 'session-chat'), leaf('memo')], ['s', 'memo']);
  assert.equal(windowContext(d, 's'), 'k');
  assert.equal(hasConversation(d, 's'), true);
  assert.equal(windowContext(d, 'memo'), undefined);
  assert.equal(hasConversation(d, 'memo'), false);
});

test('手前に出すと、同じコンテキストの窓が重なりを保ったまま後ろに続く', () => {
  assert.deepEqual(props(raise(mixed(), 'a')).order, ['memo', 'b', 'd', 'c', 'a']);
});

test('最小化した窓は、押した窓だけを戻す', () => {
  const next = props(raise(mixed({ minimized: ['a', 'c'] }), 'a'));
  assert.deepEqual(next.minimized, ['c']);
  assert.equal(next.order.at(-1), 'a');
});

test('コンテキストを指さない窓と group の無い raise は、その窓だけを出す', () => {
  assert.deepEqual(props(raise(mixed(), 'memo')).order, ['a', 'b', 'c', 'd', 'memo']);
  assert.deepEqual(props(raise(mixed(), 'a', false)).order, ['memo', 'b', 'c', 'd', 'a']);
});

test('並びが変わらなければ木を変えず、raise は undo に積まない', () => {
  const d = raise(mixed(), 'a');
  assert.equal(raise(d, 'a'), d);
  assert.equal(UNDOABLE({ type: 'raise', parent: 'r', child: 'a', group: true }), false);
});

test('コンテキストの名前は、全量と差分に追従する', () => {
  const summary = (id: string, name: string): ContextSummary => ({ id, name, state: 'open', conversations: [], progress: { completed: 0, total: 0 }, updatedAt: 1 });
  let got: ReadonlyMap<string, string> = new Map();
  followContextNames(
    {
      watch: (_resource, w) => {
        w.snapshot([summary('k', '請求'), summary('j', '旅行')], 1);
        w.delta({ upsert: [summary('k', '請求の直し')], remove: ['j'] }, 2);
        return () => undefined;
      },
    },
    (names) => (got = names),
  );
  assert.deepEqual([...got], [['k', '請求の直し']]);
});

test('見えている段より上か下に点滅しているボタンがあるかを、向きごとに答える', () => {
  const height = 28;
  const row = (n: number, flashing: boolean) => ({ top: n * height + 3, bottom: n * height + 25, flashing });
  assert.deepEqual(flashBeyond([row(0, true), row(1, false)], height), { up: false, down: false }, '見えている段は数えない');
  assert.deepEqual(flashBeyond([row(-1, true), row(0, false), row(1, false)], height), { up: true, down: false });
  assert.deepEqual(flashBeyond([row(-2, false), row(0, true), row(2, true)], height), { up: false, down: true });
});

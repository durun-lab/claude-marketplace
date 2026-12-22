import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Intent } from '@durun-os/sdk';
import { contextLeaves, migrate, reduce, restore, shelvedIds, validate } from '../src/layout.ts';
import { parentOf, workspaceOf } from '../src/tree.ts';
import type { ContainerNode, FreeProps, LayoutAction, LayoutDoc, LayoutNode, SplitProps, TabsProps } from '../src/types.ts';

let n = 0;
const newId = (): string => `x${++n}`;
const run = (doc: LayoutDoc, ...actions: LayoutAction[]): LayoutDoc => {
  let d = doc;
  for (const a of actions) {
    d = reduce(d, a, newId);
    assert.equal(validate(d), undefined, `${a.type} の後の木が崩れた`);
  }
  return d;
};
const close = (id = 'k'): LayoutAction => ({ type: 'context/close', id });
const reopen = (id = 'k', intents: Intent[] = []): LayoutAction => ({ type: 'context/reopen', id, intents });
const leaf = (id: string, context?: string): LayoutNode => ({ id, kind: 'leaf', app: 'doc', intent: { action: 'view', type: 'doc', target: id, ...(context ? { context } : {}) } });
const box = (id: string, layout: ContainerNode['layout'], children: string[], props: ContainerNode['props']): ContainerNode => ({ id, kind: 'container', layout, children, props });
const free = (id: string, order: string[], extra: Partial<FreeProps> = {}): ContainerNode => box(id, 'free', order, { rects: Object.fromEntries(order.map((c, i) => [c, { x: i * 10, y: i * 10, width: 300, height: 200 }])), order, ...extra });
const make = (nodes: LayoutNode[], extra: Partial<LayoutDoc> = {}): LayoutDoc => {
  const d: LayoutDoc = {
    version: 2,
    windows: [{ bounds: { x: 0, y: 0, width: 1000, height: 800 }, workspace: 'w1' }],
    workspaces: [{ id: 'w1', name: '1', rootId: 'r1' }, { id: 'w2', name: '2', rootId: 'r2' }],
    nodes: Object.fromEntries(nodes.map((x) => [x.id, x])),
    ...extra,
  };
  assert.equal(validate(d), undefined);
  return d;
};
/** 省ける項目の undefined と、割り算の端数を均して比べる。 */
const plain = (d: LayoutDoc): unknown => JSON.parse(JSON.stringify(d, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));
const roundTrip = (d: LayoutDoc): LayoutDoc => {
  const closed = run(d, close());
  assert.deepEqual(contextLeaves(closed, 'k'), []);
  const back = run(closed, reopen());
  assert.deepEqual(plain(back), plain(d));
  return closed;
};

test('分割の中の葉だけを外し、開き直すと並びと比率が戻る', () => {
  const closed = roundTrip(make([free('r1', ['p']), free('r2', []), box('p', 'split', ['a', 'x', 'b'], { dir: 'row', ratios: [0.2, 0.5, 0.3] }), leaf('a', 'k'), leaf('x'), leaf('b', 'k')]));
  assert.deepEqual((closed.nodes.r1 as ContainerNode).children, ['x'], '残った葉は、畳まれた枝の場所に残る');
  assert.deepEqual(shelvedIds(closed).sort(), ['a', 'b']);
});

test('枠ごと、ほかのデスクトップ、タブ、最小化、最大化が元に戻る', () => {
  roundTrip(
    make([
      free('r1', ['t', 'x', 'p', 'm'], { minimized: ['m'], maximized: 'p' }),
      free('r2', ['y', 's']),
      box('t', 'tabs', ['a', 'z', 'b'], { active: 'b' }),
      box('p', 'split', ['c', 'd'], { dir: 'column', ratios: [0.4, 0.6] }),
      box('s', 'grid', ['e', 'u', 'v'], { cols: 2 }),
      leaf('a', 'k'), leaf('b', 'k'), leaf('c', 'k'), leaf('d', 'k'), leaf('e', 'k'), leaf('z'), leaf('x'), leaf('y'), leaf('u'), leaf('v'),
      leaf('m', 'k'),
    ].map((node) => (node.id === 'r1' ? free('r1', ['t', 'x', 'm', 'p'], { minimized: ['m'], maximized: 'p' }) : node))),
  );
});

test('開き直した枠は、閉じている間に開いた枠より手前に、元の重なり順で出る', () => {
  const d = make([free('r1', ['a', 'x', 'b']), free('r2', []), leaf('a', 'k'), leaf('x'), leaf('b', 'k')]);
  const back = run(d, close(), { type: 'open', app: 'doc', intent: { action: 'view', type: 'doc' }, to: { kind: 'append', parent: 'r1' } }, reopen());
  assert.deepEqual((back.nodes.r1 as ContainerNode & { props: FreeProps }).props.order.filter((c) => ['a', 'x', 'b'].includes(c)), ['x', 'a', 'b']);
});

const outer = { id: 'o1', rootId: 'ro', bounds: { x: 1200, y: 100, width: 500, height: 400 } };
const outerDoc = (second?: string): LayoutDoc => make([free('r1', []), free('r2', []), box('ro', 'free', ['p'], { rects: { p: { x: 0, y: 0, width: 500, height: 400 } }, order: ['p'], maximized: 'p' }), box('p', 'split', ['a', 'b'], { dir: 'row', ratios: [0.5, 0.5] }), leaf('a', 'k'), leaf('b', second)], { outer: [outer] });

test('外の窓は中身が全部片付けば閉じ、開き直すと同じ位置に戻る。ほかの葉があれば残る', () => {
  assert.deepEqual(roundTrip(outerDoc('k')).outer, []);
  assert.equal(roundTrip(outerDoc()).outer?.length, 1);
});

test('外の窓を分け合う 2 つのコンテキストは、閉じた順のまま開き直しても同じ外の窓に戻る', () => {
  const back = run(outerDoc('j'), close('k'), close('j'), reopen('k'), reopen('j'));
  assert.equal(back.outer?.length, 1);
  const root = back.nodes[back.outer?.[0]?.rootId ?? ''] as ContainerNode;
  assert.equal(root.children.length, 1);
  assert.equal(parentOf(back, 'a')?.id, parentOf(back, 'b')?.id);
});

test('元のデスクトップが無ければ、今のデスクトップに浮かせる', () => {
  const d = make([free('r1', []), free('r2', ['p']), box('p', 'split', ['a', 'x'], { dir: 'row', ratios: [0.5, 0.5] }), leaf('a', 'k'), leaf('x')]);
  const back = run(d, close(), { type: 'ws/remove', id: 'w2' }, reopen());
  assert.equal(workspaceOf(back, 'a'), 'w1');
  assert.deepEqual((back.nodes.r1 as ContainerNode & { props: FreeProps }).props.rects.a, { x: 0, y: 0, width: 300, height: 200 });
});

test('隣の葉がほかのデスクトップへ移っていたら、ついて行かずに元のデスクトップへ戻る', () => {
  const d = make([free('r1', ['p']), free('r2', []), box('p', 'split', ['a', 'x'], { dir: 'row', ratios: [0.5, 0.5] }), leaf('a', 'k'), leaf('x')]);
  const back = run(d, close(), { type: 'ws/send', node: 'x', id: 'w2' }, reopen());
  assert.equal(workspaceOf(back, 'a'), 'w1');
  assert.equal(workspaceOf(back, 'x'), 'w2');
});

test('整列していた枠は、閉じている間に変わったデスクトップの大きさに合わせて戻る', () => {
  const rects = { a: { x: 0, y: 0, width: 400, height: 600 }, b: { x: 400, y: 0, width: 400, height: 600 } };
  const d = make([box('r1', 'free', ['a', 'b'], { rects, order: ['a', 'b'], area: { width: 800, height: 600 } }), free('r2', []), leaf('a', 'k'), leaf('b')]);
  const back = run(d, close(), { type: 'fit', parent: 'r1', area: { width: 1000, height: 600 } }, reopen());
  assert.deepEqual((back.nodes.r1 as ContainerNode & { props: FreeProps }).props.rects.a, { x: 0, y: 0, width: 500, height: 600 });
});

test('葉が無いコンテキストを閉じても木は変わらず、開き直すと渡した Intent を並べて開く', () => {
  const d = make([free('r1', ['x']), free('r2', []), leaf('x')]);
  assert.equal(reduce(d, close(), newId), d);
  assert.equal(reduce(d, reopen(), newId), d);
  const intents: Intent[] = [{ action: 'view', type: 'session-chat', target: 'c1', context: 'k' }, { action: 'view', type: 'context', context: 'k' }];
  const back = run(d, reopen('k', intents));
  const [a, b] = contextLeaves(back, 'k') as [string, string];
  assert.equal(parentOf(back, a)?.id, parentOf(back, b)?.id);
  assert.equal(((back.nodes[parentOf(back, a)?.id ?? ''] as ContainerNode).props as SplitProps).dir, 'row');
  assert.equal(reduce(back, reopen('k', intents), newId), back, '葉があれば足さない');
});

test('閉じている間に開いた葉があるまま、もう一度閉じて開き直すと、どちらも戻る', () => {
  const d = make([free('r1', ['a', 'x']), free('r2', []), leaf('a', 'k'), leaf('x')]);
  const back = run(d, close(), { type: 'open', app: 'doc', intent: { action: 'view', type: 'doc', context: 'k' }, to: { kind: 'dock', target: 'x', zone: 'center' } }, close(), reopen());
  assert.equal(contextLeaves(back, 'k').length, 2);
  assert.equal(back.shelf, undefined);
});

test('undo と redo は、しまった配置ごと戻す。しまった葉の Intent は今のものを使う', () => {
  const d = make([free('r1', ['a']), free('r2', []), leaf('a', 'k')]);
  const closed = run(d, close());
  const undone = restore(d, closed);
  assert.equal(undone.shelf, undefined);
  assert.deepEqual(contextLeaves(undone, 'k'), ['a']);
  const moved = run(undone, { type: 'intent', leaf: 'a', intent: { action: 'view', type: 'doc', target: 'b', context: 'k' } });
  const redone = restore(closed, moved);
  assert.equal(validate(redone), undefined);
  const node = redone.shelf?.k?.[0]?.nodes.a;
  assert.equal(node?.kind === 'leaf' && node.intent.target, 'b');
});

test('しまった配置は保存と読み直しで残り、崩れたものだけを捨てる', () => {
  const d = run(make([free('r1', ['a', 'b']), free('r2', []), leaf('a', 'k'), leaf('b', 'j')]), close('k'), close('j'));
  const loaded = migrate(JSON.parse(JSON.stringify(d))) as LayoutDoc;
  assert.deepEqual(Object.keys(loaded.shelf ?? {}), ['k', 'j']);
  const broken = JSON.parse(JSON.stringify(d));
  broken.shelf.k[0].nodes = {};
  broken.shelf.z = 'x';
  assert.notEqual(validate(broken), undefined);
  const cleaned = migrate(broken) as LayoutDoc;
  assert.equal(validate(cleaned), undefined);
  assert.deepEqual(Object.keys(cleaned.shelf ?? {}), ['j']);
});

test('選んでいなかったタブの葉を戻しても、選んでいるタブは変わらない', () => {
  const d = make([free('r1', ['t']), free('r2', []), box('t', 'tabs', ['a', 'x', 'y'], { active: 'x' }), leaf('a', 'k'), leaf('x'), leaf('y')]);
  const back = run(d, close(), { type: 'activeTab', parent: 't', child: 'y' }, reopen());
  assert.equal(((back.nodes.t as ContainerNode).props as TabsProps).active, 'y');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDoc, reduce, validate } from '../src/layout.ts';
import type { FreeProps, LayoutDoc, SplitProps } from '../src/shared.ts';

let n = 0;
const newId = (): string => `x${++n}`;

test('初めの配置は検証を通る', () => {
  assert.equal(validate(defaultDoc()), undefined);
});

test('崩れた木を見つける', () => {
  const d = defaultDoc();
  const dangling: LayoutDoc = { ...d, nodes: { ...d.nodes, work: { ...d.nodes.work, children: ['chat', 'nope'] } as LayoutDoc['nodes'][string] } };
  assert.match(String(validate(dangling)), /nope/);
  const twoParents = structuredClone(d);
  (twoParents.nodes.desk as { children: string[] }).children.push('chat');
  ((twoParents.nodes.desk as { props: FreeProps }).props.rects).chat = { x: 0, y: 0, width: 200, height: 200 };
  assert.match(String(validate(twoParents)), /親が 2 つ/);
  assert.equal(validate({ version: 2 }), '形が違う');
});

test('開いて閉じると、葉と矩形と重なり順が揃って増減する', () => {
  const opened = reduce(defaultDoc(), { type: 'open', parent: 'desk', app: 'notes', intent: { action: 'view', type: 'notes' }, rect: { x: 10, y: 10, width: 300, height: 300 } }, newId);
  const id = (opened.nodes.desk as { children: string[] }).children.at(-1) ?? '';
  assert.equal(validate(opened), undefined);
  assert.equal((opened.nodes.desk as { props: FreeProps }).props.order.at(-1), id);
  const closed = reduce(opened, { type: 'close', parent: 'desk', child: 'work' }, newId);
  assert.equal(validate(closed), undefined);
  assert.equal(closed.nodes.pane1, undefined, '閉じた枠の中の葉も消える');
});

test('手前に出すと重なり順の末尾に移る', () => {
  const d = reduce(defaultDoc(), { type: 'raise', parent: 'desk', child: 'work' }, newId);
  assert.deepEqual((d.nodes.desk as { props: FreeProps }).props.order, ['notes', 'work']);
});

test('比率は足して 1 にそろえ、小さすぎる比率は断る', () => {
  const d = reduce(defaultDoc(), { type: 'ratios', parent: 'work', ratios: [1, 3] }, newId);
  assert.deepEqual((d.nodes.work as { props: SplitProps }).props.ratios, [0.25, 0.75]);
  const same = defaultDoc();
  assert.equal(reduce(same, { type: 'ratios', parent: 'work', ratios: [0.01, 0.99] }, newId), same);
});

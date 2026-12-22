import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDoc, frontLeaves, migrate, reduce, replacedLeaves, restore, validate } from '../src/layout.ts';
import { parentOf } from '../src/tree.ts';
import type { ContainerNode, FreeProps, LayoutAction, LayoutDoc, SplitProps, TabsProps } from '../src/types.ts';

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
const box = (d: LayoutDoc, id: string): ContainerNode => d.nodes[id] as ContainerNode;

test('初めの配置は検証を通る', () => {
  assert.equal(validate(defaultDoc()), undefined);
});

test('崩れた木を見つける', () => {
  const d = defaultDoc();
  const dangling = structuredClone(d);
  box(dangling, 'work').children = ['chat', 'nope'];
  assert.match(String(validate(dangling)), /nope/);
  const twoParents = structuredClone(d);
  box(twoParents, 'desk').children.push('chat');
  (box(twoParents, 'desk').props as FreeProps).rects.chat = { x: 0, y: 0, width: 200, height: 200 };
  assert.match(String(validate(twoParents)), /親が 2 つ/);
  assert.equal(validate({ version: 3 }), '形が違う');
});

test('版 1 の木をデスクトップ 1 つの版 2 に上げる', () => {
  const v1 = { version: 1, windows: [{ rootId: 'desk', bounds: { x: 0, y: 0, width: 800, height: 600 } }], nodes: { desk: { id: 'desk', kind: 'container', layout: 'free', props: { rects: {}, order: [] }, children: [] } } };
  const up = migrate(v1) as LayoutDoc;
  assert.equal(validate(up), undefined);
  assert.equal(up.workspaces[0]?.rootId, 'desk');
});

test('根がタイルのデスクトップは、最大化した枠 1 つに包む。根の並べ方は替えられない', () => {
  const d = structuredClone(defaultDoc());
  // 前の版で作られた、根がタイル（split）のデスクトップ
  d.nodes.desk2 = { id: 'desk2', kind: 'container', layout: 'split', props: { dir: 'row', ratios: [] }, children: [] };
  const up = migrate(d) as LayoutDoc;
  assert.equal(validate(up), undefined);
  const root = box(up, up.workspaces[1]?.rootId ?? '');
  assert.equal((root.props as FreeProps).maximized, 'desk2');
  const same = defaultDoc();
  assert.equal(reduce(same, { type: 'relayout', node: 'desk', layout: 'tabs' }, newId), same);
});

test('開いて閉じると、葉と矩形と重なり順が揃って増減する', () => {
  const opened = run(defaultDoc(), { type: 'open', app: 'notes', intent: { action: 'view', type: 'notes' }, to: { kind: 'float', parent: 'desk', rect: { x: 10, y: 10, width: 300, height: 300 } } });
  const id = box(opened, 'desk').children.at(-1) ?? '';
  assert.equal((box(opened, 'desk').props as FreeProps).order.at(-1), id);
  const closed = run(opened, { type: 'close', node: 'work' });
  assert.equal(closed.nodes.pane1, undefined, '閉じた枠の中の葉も消える');
});

test('葉を閉じて子が 1 つになった split は畳まれ、枠の矩形は残った子へ移る', () => {
  const d = run(defaultDoc(), { type: 'close', node: 'chat' });
  assert.equal(d.nodes.work, undefined);
  assert.ok((box(d, 'desk').props as FreeProps).rects.pane1);
  assert.equal(parentOf(d, 'pane1')?.id, 'desk');
});

test('葉の右へ置くと、同じ向きの split なら隣に入り、比率を半分ずつ分ける', () => {
  const d = run(defaultDoc(), { type: 'relocate', node: 'notes', to: { kind: 'dock', target: 'pane1', zone: 'right' } });
  assert.deepEqual(box(d, 'work').children, ['chat', 'pane1', 'notes']);
  const r = (box(d, 'work').props as SplitProps).ratios;
  assert.ok(Math.abs((r[1] ?? 0) - 0.29) < 1e-9 && Math.abs((r[2] ?? 0) - 0.29) < 1e-9);
});

test('違う向きで置くと包む。真ん中に置くとタブになる', () => {
  const below = run(defaultDoc(), { type: 'relocate', node: 'notes', to: { kind: 'dock', target: 'pane1', zone: 'bottom' } });
  const col = parentOf(below, 'notes') as ContainerNode;
  assert.equal((col.props as SplitProps).dir, 'column');
  assert.deepEqual(col.children, ['pane1', 'notes']);
  const tabbed = run(defaultDoc(), { type: 'relocate', node: 'notes', to: { kind: 'dock', target: 'chat', zone: 'center' } });
  const tabs = parentOf(tabbed, 'notes') as ContainerNode;
  assert.equal(tabs.layout, 'tabs');
  assert.equal((tabs.props as TabsProps).active, 'notes');
});

test('子を自分の中へは置けない。親の split へ置き直すと、畳まれた先の子に置く', () => {
  const d = defaultDoc();
  assert.equal(reduce(d, { type: 'relocate', node: 'work', to: { kind: 'dock', target: 'chat', zone: 'left' } }, newId), d);
  const moved = run(d, { type: 'relocate', node: 'chat', to: { kind: 'dock', target: 'work', zone: 'bottom' } });
  assert.equal((parentOf(moved, 'chat')?.props as SplitProps).dir, 'column');
});

test('並べ方を替えて戻すと、前の比率が戻る', () => {
  const d = run(defaultDoc(), { type: 'relayout', node: 'work', layout: 'tabs' }, { type: 'relayout', node: 'work', layout: 'split', dir: 'row' });
  assert.deepEqual((box(d, 'work').props as SplitProps).ratios, [0.42, 0.58]);
  const free = run(defaultDoc(), { type: 'relayout', node: 'work', layout: 'free' });
  assert.ok((box(free, 'work').props as FreeProps).rects.chat);
});

test('枠を浮かせて別のデスクトップへ送り、デスクトップを複製・削除する', () => {
  const floated = run(defaultDoc(), { type: 'relocate', node: 'chat', to: { kind: 'float', parent: 'desk', rect: { x: 0, y: 0, width: 300, height: 300 } } });
  assert.equal(parentOf(floated, 'chat')?.id, 'desk');
  const sent = run(floated, { type: 'ws/send', node: 'chat', id: 'ws2' });
  assert.equal(parentOf(sent, 'chat')?.id, 'desk2');
  const dup = run(sent, { type: 'ws/duplicate', id: 'ws2' });
  assert.equal(dup.workspaces.length, 3);
  assert.equal(dup.windows[0]?.workspace, dup.workspaces[2]?.id);
  const removed = run(dup, { type: 'ws/remove', id: 'ws2' });
  assert.equal(removed.nodes.desk2, undefined);
  assert.equal(removed.workspaces.length, 2);
});

test('最後のデスクトップは消せない。足すと空の自由配置のデスクトップに替わる', () => {
  const one = run(defaultDoc(), { type: 'ws/remove', id: 'ws2' });
  assert.equal(reduce(one, { type: 'ws/remove', id: 'ws1' }, newId), one);
  const added = run(one, { type: 'ws/add', name: '新しい' });
  const ws = added.workspaces.at(-1);
  assert.equal(added.windows[0]?.workspace, ws?.id);
  const root = box(added, ws?.rootId ?? '');
  assert.equal(root.layout, 'free');
  assert.equal(root.children.length, 0);
});

test('undo で戻すとき、ペインの URL は今のものを使う', () => {
  const before = defaultDoc();
  const after = run(before, { type: 'close', node: 'notes' }, { type: 'intent', leaf: 'pane1', intent: { action: 'view', type: 'url', target: 'https://b.example/' } });
  const back = restore(before, after);
  assert.ok(back.nodes.notes);
  assert.equal((back.nodes.pane1 as { intent: { target?: string } }).intent.target, 'https://b.example/');
});

test('比率は足して 1 にそろえ、小さすぎる比率は断る', () => {
  const d = run(defaultDoc(), { type: 'ratios', parent: 'work', ratios: [1, 3] });
  assert.deepEqual((box(d, 'work').props as SplitProps).ratios, [0.25, 0.75]);
  const same = defaultDoc();
  assert.equal(reduce(same, { type: 'ratios', parent: 'work', ratios: [0.01, 0.99] }, newId), same);
});

const BOUNDS = { x: 2000, y: 100, width: 500, height: 400 };

test('窓をホストの外へ出すと、中の窓 1 つを最大化した外の窓になり、ほかの外の窓へはペインとして入る', () => {
  const d = run(defaultDoc(), { type: 'outer/open', node: 'notes', id: 'w1', bounds: BOUNDS });
  const root = d.outer?.[0]?.rootId ?? '';
  assert.deepEqual(box(d, root).children, ['notes']);
  assert.equal((box(d, root).props as FreeProps).maximized, 'notes');
  assert.ok(!box(d, 'desk').children.includes('notes'));
  const two = run(d, { type: 'outer/open', node: 'pane1', id: 'w2', bounds: BOUNDS });
  const merged = run(two, { type: 'relocate', node: 'pane1', to: { kind: 'dock', target: 'notes', zone: 'right' } });
  assert.equal(merged.outer?.length, 1, '中身が無くなった外の窓は閉じる');
  const inner = box(merged, box(merged, root).children[0] ?? '');
  assert.equal(inner.layout, 'split');
  assert.deepEqual(inner.children, ['notes', 'pane1']);
  assert.equal((box(merged, root).props as FreeProps).maximized, inner.id, '包んだ枝を最大化したまま');
});

test('外の窓の中身を閉じるか別のデスクトップへ送ると、外の窓も閉じる', () => {
  const d = run(defaultDoc(), { type: 'outer/open', node: 'notes', id: 'w1', bounds: BOUNDS });
  assert.equal(run(d, { type: 'close', node: 'notes' }).outer?.length, 0);
  const back = run(d, { type: 'ws/send', node: 'notes', id: 'ws1' });
  assert.equal(back.outer?.length, 0);
  assert.ok(box(back, 'desk').children.includes('notes'));
  assert.equal(run(d, { type: 'outer/close', id: 'w1' }).nodes.notes, undefined);
});

test('デスクトップの大きさに合わせると、整列した枠を伸ばして大きさを覚える', () => {
  const d = run(defaultDoc(), { type: 'rects', parent: 'desk', rects: { work: { x: 0, y: 0, width: 600, height: 800 }, notes: { x: 600, y: 0, width: 600, height: 800 } } });
  const first = run(d, { type: 'fit', parent: 'desk', area: { width: 1200, height: 800 } });
  assert.deepEqual((box(first, 'desk').props as FreeProps).area, { width: 1200, height: 800 });
  const wide = run(first, { type: 'fit', parent: 'desk', area: { width: 1600, height: 800 } });
  assert.deepEqual((box(wide, 'desk').props as FreeProps).rects.notes, { x: 800, y: 0, width: 800, height: 800 });
  assert.equal(reduce(wide, { type: 'fit', parent: 'desk', area: { width: 1600, height: 800 } }, newId), wide, '同じ大きさなら木を変えない');
});

test('外の窓を元の窓に戻すと、中のペインごと今のデスクトップへ、外の窓の今の位置で浮かぶ', () => {
  const two = run(defaultDoc(), { type: 'outer/open', node: 'notes', id: 'w1', bounds: BOUNDS }, { type: 'outer/open', node: 'pane1', id: 'w2', bounds: BOUNDS });
  const merged = run(two, { type: 'relocate', node: 'pane1', to: { kind: 'dock', target: 'notes', zone: 'right' } });
  const tile = box(merged, merged.outer?.[0]?.rootId ?? '').children[0] ?? '';
  const back = run(merged, { type: 'outer/rejoin', id: 'w1' });
  assert.equal(back.outer?.length, 0);
  assert.ok(box(back, 'desk').children.includes(tile));
  assert.deepEqual(box(back, tile).children, ['notes', 'pane1'], 'ペインはまとめて戻る');
  const host = back.windows[0]?.bounds ?? BOUNDS;
  assert.deepEqual((box(back, 'desk').props as FreeProps).rects[tile], { x: BOUNDS.x - host.x, y: BOUNDS.y - host.y, width: 500, height: 400 });
});

test('元の窓に戻すとき、デスクトップの大きさが分かっていれば見出しが中に残るよう寄せる', () => {
  const d = run(defaultDoc(), { type: 'fit', parent: 'desk', area: { width: 1000, height: 700 } }, { type: 'outer/open', node: 'notes', id: 'w1', bounds: BOUNDS });
  const back = run(d, { type: 'outer/rejoin', id: 'w1' });
  assert.deepEqual((box(back, 'desk').props as FreeProps).rects.notes, { x: 880, y: 40, width: 500, height: 400 });
  const at = run(d, { type: 'outer/rejoin', id: 'w1', rect: { x: 10, y: 20, width: 300, height: 200 } });
  assert.deepEqual((box(at, 'desk').props as FreeProps).rects.notes, { x: 10, y: 20, width: 300, height: 200 });
  assert.equal(reduce(d, { type: 'outer/rejoin', id: 'nope' }, newId), d, '無い外の窓は木を変えない');
});

test('外の窓をホストの窓のペインやタブとして戻すと、外の窓は閉じる', () => {
  const d = run(defaultDoc(), { type: 'outer/open', node: 'notes', id: 'w1', bounds: BOUNDS });
  const pane = run(d, { type: 'relocate', node: 'notes', to: { kind: 'dock', target: 'chat', zone: 'bottom' } });
  assert.equal(pane.outer?.length, 0);
  assert.equal(parentOf(pane, 'notes')?.layout, 'split');
  const tab = run(d, { type: 'relocate', node: 'notes', to: { kind: 'dock', target: 'chat', zone: 'center' } });
  assert.equal(tab.outer?.length, 0);
  assert.equal(parentOf(tab, 'notes')?.layout, 'tabs');
});

test('Intent で開く葉は、near の葉の右、無ければ同じコンテキストの葉の右に置き、アプリは Intent の type', () => {
  const base = run(defaultDoc(), { type: 'intent', leaf: 'chat', intent: { action: 'view', type: 'session', target: 'c1', context: 'k1' } });
  const doc = { action: 'view' as const, type: 'doc', target: 'r1', context: 'k1' };
  const opened = run(base, { type: 'openIntent', intent: doc });
  const leaf = Object.values(opened.nodes).find((x) => x.kind === 'leaf' && x.app === 'doc');
  assert.ok(leaf?.kind === 'leaf');
  assert.deepEqual(leaf.intent, doc);
  assert.deepEqual(box(opened, 'work').children, ['chat', leaf.id, 'pane1'], '会話の葉のすぐ右に入る');
  const near = run(base, { type: 'openIntent', intent: doc, near: 'notes' });
  assert.equal(parentOf(near, 'notes')?.layout, 'split', 'near の葉と並べる');
  // 手前に同じコンテキストのほかの葉があっても、Intent を出した会話の葉の隣を先にする。
  const front = run(base, { type: 'intent', leaf: 'notes', intent: { action: 'view', type: 'context', context: 'k1' } }, { type: 'raise', parent: 'desk', child: 'notes' });
  const byChat = run(front, { type: 'openIntent', intent: doc, by: 'c1' });
  assert.equal(box(byChat, 'work').children.length, 3, '会話の葉のある窓に入る');
  const noBy = run(front, { type: 'openIntent', intent: doc });
  assert.equal(parentOf(noBy, 'notes')?.layout, 'split', 'by が無ければ手前の葉の隣');
});

test('同じコンテキストの葉が今のデスクトップに無ければ、今のデスクトップに浮かせる', () => {
  const doc = { action: 'view' as const, type: 'doc', target: 'r1', context: 'k9' };
  const d = run(defaultDoc(), { type: 'openIntent', intent: doc });
  const id = (box(d, 'desk').props as FreeProps).order.at(-1) as string;
  const n = d.nodes[id];
  assert.equal(n?.kind === 'leaf' && n.app, 'doc');
  assert.ok((box(d, 'desk').props as FreeProps).rects[id]);
  // ほかのデスクトップにある同じコンテキストの葉の隣には開かない。
  const other = run(defaultDoc(), { type: 'ws/send', id: 'ws2', node: 'notes' }, { type: 'intent', leaf: 'notes', intent: { action: 'view', type: 'notes', context: 'k9' } }, { type: 'openIntent', intent: doc });
  assert.equal(parentOf(other, 'notes')?.id, 'desk2');
});

test('behind で開く葉は、浮かせるときに今の窓の奥へ入り、手前の葉を替えない', () => {
  const intent = { action: 'view' as const, type: 'doc', context: 'k9' };
  const before = defaultDoc();
  const d = run(before, { type: 'openIntent', intent, by: 'c1', behind: true });
  const { order } = box(d, 'desk').props as FreeProps;
  const n = d.nodes[order[0] as string];
  assert.ok(n?.kind === 'leaf');
  assert.deepEqual([n.app, n.by], ['doc', 'c1']);
  assert.deepEqual(order.slice(1), (box(before, 'desk').props as FreeProps).order);
  assert.equal(frontLeaves(d)[0], frontLeaves(before)[0]);
  assert.equal(validate(d), undefined);
});

test('開いた会話の印は、人間がアプリを替えた葉と、複製したデスクトップの葉には残さない', () => {
  const d = run(defaultDoc(), { type: 'openIntent', intent: { action: 'view', type: 'doc', context: 'k9' }, by: 'c1' });
  const marked = (x: typeof d): string[] => Object.values(x.nodes).flatMap((n) => (n.kind === 'leaf' && n.by ? [n.id] : []));
  const [id] = marked(d);
  assert.equal(marked(run(d, { type: 'ws/duplicate', id: 'ws1' })).length, 1);
  assert.deepEqual(marked(run(d, { type: 'intent', leaf: id as string, intent: { action: 'view', type: 'doc' } })), [id], 'アプリが Intent を書き換えても残る');
  assert.deepEqual(marked(run(d, { type: 'setApp', leaf: id as string, app: 'notes', intent: { action: 'view', type: 'notes' } })), []);
});

test('Intent を出した会話の「差分」の葉が手前にあっても、会話の葉の隣に開く', () => {
  const context = 'k1';
  const base = run(
    defaultDoc(),
    { type: 'setApp', leaf: 'chat', app: 'session-chat', intent: { action: 'view', type: 'session-chat', target: 'c1', context } },
    { type: 'setApp', leaf: 'notes', app: 'review', intent: { action: 'view', type: 'review', target: 'c1', context } },
    { type: 'raise', parent: 'desk', child: 'notes' },
  );
  const d = run(base, { type: 'openIntent', intent: { action: 'view', type: 'doc', target: 'r1', context }, by: 'c1' });
  assert.equal(box(d, 'work').children.length, 3);
  assert.equal(parentOf(d, 'notes')?.id, 'desk');
});

test('アプリの替わった葉は、替えたときも元に戻したときも分かる。増えた葉と閉じた葉は数えない', () => {
  const before = defaultDoc();
  const after = run(before, { type: 'setApp', leaf: 'notes', app: 'session-chat', intent: { action: 'view', type: 'session-chat' } });
  assert.deepEqual(replacedLeaves(before, after), ['notes']);
  assert.deepEqual(replacedLeaves(after, restore(before, after)), ['notes']);
  const closed = run(before, { type: 'close', node: 'notes' });
  assert.deepEqual(replacedLeaves(before, closed), []);
  assert.deepEqual(replacedLeaves(closed, before), []);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Pending } from '@durun-os/sdk';
import { type AttentionSummary, createAttention, type Marks, markUnder, type Notice, noticeOf, noticeText, revealLeaf, targetLeaf } from '../src/attention.ts';
import type { LayoutDoc } from '../src/types.ts';

const conv = (id: string, state: Conversation['state'], extra: Partial<Conversation> = {}): Conversation =>
  ({ id, ownership: 'owned', state, claudeSessionId: id, cwd: 'E:\\work\\repo', title: '', labels: {}, pending: [], updatedAt: 0, ...extra }) as Conversation;
const perm = (id: string): Pending => ({ id, kind: 'permission', tool: 'Bash', input: {} });
const leaf = (id: string, target?: string) => ({ id, kind: 'leaf' as const, app: 'session-chat', intent: { action: 'view' as const, type: 'session-chat', ...(target ? { target } : {}) } });

/** デスクトップ 2 つ。w1 に会話 c1 の葉 a（タブの奥）と別の枠 b、w2 に会話 c2 の葉 d（最小化）。外の窓に会話 c3 の葉 e。 */
const doc = (): LayoutDoc => ({
  version: 2,
  windows: [{ bounds: { x: 0, y: 0, width: 800, height: 600 }, workspace: 'w1' }],
  workspaces: [
    { id: 'w1', name: '1', rootId: 'r1' },
    { id: 'w2', name: '2', rootId: 'r2' },
  ],
  nodes: {
    r1: { id: 'r1', kind: 'container', layout: 'free', props: { rects: {}, order: ['t', 'b'], maximized: 'b' }, children: ['t', 'b'] },
    t: { id: 't', kind: 'container', layout: 'tabs', props: { active: 'x' }, children: ['x', 'a'] },
    x: leaf('x'),
    a: leaf('a', 'c1'),
    b: leaf('b'),
    r2: { id: 'r2', kind: 'container', layout: 'free', props: { rects: {}, order: ['d'], minimized: ['d'] }, children: ['d'] },
    d: leaf('d', 'c2'),
    r3: { id: 'r3', kind: 'container', layout: 'free', props: { rects: {}, order: ['e'] }, children: ['e'] },
    e: leaf('e', 'c3'),
  },
  outer: [{ id: 'o1', rootId: 'r3', bounds: { x: 0, y: 0, width: 300, height: 200 } }],
});

test('返答の終わり・新しい確認待ち・エラーで知らせる。初めて見た会話と、変わらない確認待ちでは知らせない', () => {
  assert.equal(noticeOf(undefined, conv('c', 'idle')), undefined);
  assert.equal(noticeOf(conv('c', 'working'), conv('c', 'idle')), 'done');
  assert.equal(noticeOf(conv('c', 'starting'), conv('c', 'idle')), undefined);
  assert.equal(noticeOf(conv('c', 'working'), conv('c', 'failed')), 'failed');
  assert.equal(noticeOf(conv('c', 'working'), conv('c', 'waiting', { pending: [perm('p1')] })), 'waiting');
  assert.equal(noticeOf(conv('c', 'waiting', { pending: [perm('p1')] }), conv('c', 'waiting', { pending: [perm('p1')] })), undefined);
  assert.equal(noticeOf(conv('c', 'waiting', { pending: [perm('p1')] }), conv('c', 'waiting', { pending: [perm('p1'), perm('p2')] })), 'waiting');
  // 見るだけの会話は pending を持たず、状態だけが waiting になる。
  assert.equal(noticeOf(conv('c', 'working'), conv('c', 'waiting')), 'waiting');
});

test('知らせの文は会話の名前か作業フォルダの名前を見出しにし、待っているものを本文に書く', () => {
  assert.deepEqual(noticeText(conv('c', 'idle'), 'done'), { title: 'repo', body: '返答が終わりました' });
  assert.deepEqual(noticeText(conv('c', 'waiting', { title: '設計', pending: [perm('p')] }), 'waiting'), { title: '設計', body: 'Bash の許可を待っています' });
  const q: Pending = { id: 'q', kind: 'question', questions: [{ question: 'どちらにしますか' }] };
  assert.equal(noticeText(conv('c', 'waiting', { pending: [q] }), 'waiting').body, 'どちらにしますか');
});

test('葉を出すには、デスクトップを移り、タブを選び、最大化している別の枠を戻して手前に出す', () => {
  assert.deepEqual(revealLeaf(doc(), 'a'), {
    actions: [
      { type: 'activeTab', parent: 't', child: 'a' },
      { type: 'maximize', parent: 'r1', child: 'b', on: false },
      { type: 'raise', parent: 'r1', child: 't' },
    ],
  });
  assert.deepEqual(revealLeaf(doc(), 'd'), { actions: [{ type: 'ws/switch', id: 'w2' }, { type: 'raise', parent: 'r2', child: 'd' }] });
  assert.deepEqual(revealLeaf(doc(), 'e'), { actions: [{ type: 'raise', parent: 'r3', child: 'e' }], outer: 'o1' });
});

test('飛ぶ先は、その会話を出している葉', () => {
  assert.equal(targetLeaf(doc(), 'c1'), 'a');
  assert.equal(targetLeaf(doc(), 'nothing'), undefined);
});

test('枠の印は中の葉の印を合わせ、答え待ちを作業中より先に出す', () => {
  const marks: Marks = { a: { state: 'working' }, x: { state: 'waiting', alert: true } };
  assert.deepEqual(markUnder(doc(), 't', marks), { state: 'waiting', alert: true });
  assert.equal(markUnder(doc(), 'b', marks), undefined);
});

const setup = () => {
  const notices: Notice[] = [];
  const published: { marks: Marks; summary: AttentionSummary }[] = [];
  const att = createAttention({ notify: (n) => notices.push(n), publish: (marks, summary) => published.push({ marks, summary }) });
  return { att, notices, published, last: () => published.at(-1) };
};

test('見ていない会話の返答が終わったら知らせ、見るまで印を残す。見たら印を外す', () => {
  const { att, notices, last } = setup();
  const d = doc();
  att.view(d, () => false);
  att.update([conv('c1', 'working')]);
  assert.deepEqual(last()?.marks, { a: { state: 'working' } });
  assert.deepEqual(last()?.summary, { working: 1, waiting: 0, alert: 0, needs: 0 });
  att.update([conv('c1', 'idle')]);
  assert.deepEqual(notices.map((n) => [n.conversation, n.kind]), [['c1', 'done']]);
  assert.deepEqual(last()?.marks, { a: { alert: true } });
  att.view(d, (l) => l === 'a');
  assert.deepEqual(last()?.marks, {});
});

test('見ている会話は知らせない。「いつも」なら見ていても知らせ、「出さない」なら知らせない', () => {
  const { att, notices } = setup();
  att.view(doc(), (l) => l === 'a');
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.equal(notices.length, 0);
  att.setMode('always');
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.equal(notices.length, 1);
  att.setMode('off');
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.equal(notices.length, 1);
});

test('見るだけの会話は、葉を開いているときだけ知らせる。持つ会話は葉が無くても知らせる', () => {
  const { att, notices, last } = setup();
  att.view(doc(), () => false);
  att.update([conv('c1', 'working', { ownership: 'observed' }), conv('z', 'working', { ownership: 'observed' }), conv('y', 'working')]);
  att.update([conv('c1', 'waiting', { ownership: 'observed' }), conv('z', 'idle', { ownership: 'observed' }), conv('y', 'idle')]);
  assert.deepEqual(notices.map((n) => [n.conversation, n.kind]), [['c1', 'waiting'], ['y', 'done']]);
  assert.deepEqual(last()?.summary, { working: 0, waiting: 1, alert: 2, needs: 2 });
});

test('次のターンが始まったら、前のターンの見ていない印を外す', () => {
  const { att, last } = setup();
  att.view(doc(), () => false);
  att.update([conv('c2', 'working')]);
  att.update([conv('c2', 'idle')]);
  assert.deepEqual(last()?.marks, { d: { alert: true } });
  att.update([conv('c2', 'working')]);
  assert.deepEqual(last()?.marks, { d: { state: 'working' } });
});

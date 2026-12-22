import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionList, Conversation, Pending, ReviewRequest } from '@durun-os/sdk';
import { type AttentionSummary, createAttention, inboxLeaf, type Marks, markUnder, needsHelp, type Notice, noticeOf, noticeText, openInboxAction, revealLeaf, reviewLeaf, targetLeaf } from '../src/attention.ts';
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

test('身元の違いは、会話が動いていても止まっていても答え待ちに数え、確かめると外す', () => {
  const { att, notices, last } = setup();
  const mismatched = (state: Conversation['state'], email: string) => conv('c1', state, { unverifiedIdentity: { email } });
  att.view(doc(), () => false);
  att.update([conv('c1', 'working')]);
  att.update([mismatched('working', 'b@example.com')]);
  att.update([mismatched('stopped', 'b@example.com')]);
  assert.deepEqual(notices.map((n) => [n.kind, n.body]), [['waiting', 'アカウントの確認待ち']]);
  assert.deepEqual(last()?.list.needs.map((n) => [n.conversation, n.kind]), [['c1', 'waiting']]);
  assert.deepEqual(last()?.marks, { a: { state: 'waiting', alert: true } });
  att.update([mismatched('stopped', 'd@example.com')]);
  assert.equal(notices.length, 2);
  att.update([conv('c1', 'stopped')]);
  assert.deepEqual(last()?.list.needs, []);
});

test('起こし直した後に初めて見た身元の違いは、知らせずに要対応へ出す。一覧から外した会話は出さない', () => {
  const { att, notices, last } = setup();
  const seen = { unverifiedIdentity: { email: 'b@example.com' } };
  att.view(doc(), () => false);
  att.update([conv('c1', 'stopped', seen), conv('c2', 'stopped', { ...seen, place: 'archive' })]);
  assert.equal(notices.length, 0);
  assert.deepEqual(last()?.list.needs.map((n) => n.conversation), ['c1']);
});

const setup = () => {
  const notices: Notice[] = [];
  const published: { marks: Marks; list: AttentionList; summary: AttentionSummary }[] = [];
  const att = createAttention({ notify: (n) => notices.push(n), publish: ({ marks, list }, summary) => published.push({ marks, list, summary }) });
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

const kinds = (l: AttentionList | undefined): [string, string][] => (l?.needs ?? []).map((n) => [n.conversation, n.kind]);

test('要対応には答え待ち・見ていない返答・見ていないエラーを数え、葉の無い会話も入れる。作業中とは重ならない', () => {
  const { att, last } = setup();
  att.view(doc(), () => false);
  att.update(['q', 'd', 'f', 'w'].map((id) => conv(id, 'working')));
  assert.deepEqual(last()?.list.working.map((w) => w.conversation), ['q', 'd', 'f', 'w']);
  att.update([conv('q', 'waiting', { title: '設計', context: 'k', pending: [perm('p')], updatedAt: 5 }), conv('d', 'idle'), conv('f', 'failed'), conv('w', 'working')]);
  assert.deepEqual(kinds(last()?.list), [['q', 'waiting'], ['d', 'done'], ['f', 'failed']]);
  assert.deepEqual(last()?.list.needs[0], { conversation: 'q', context: 'k', kind: 'waiting', title: '設計', body: 'Bash の許可を待っています', at: 5 });
  assert.deepEqual(last()?.list.working, [{ conversation: 'w' }]);
  assert.deepEqual(last()?.summary, { working: 1, waiting: 1, alert: 3, needs: 3 });
});

test('答え待ちは見ても残り、答えると消える。答える前に止めた会話も消える', () => {
  const { att, last } = setup();
  att.view(doc(), (l) => l === 'a');
  att.update([conv('c1', 'working'), conv('c2', 'working')]);
  att.update([conv('c1', 'waiting', { pending: [perm('p')] }), conv('c2', 'waiting', { pending: [perm('p')] })]);
  assert.deepEqual(kinds(last()?.list), [['c1', 'waiting'], ['c2', 'waiting']]);
  att.update([conv('c1', 'working'), conv('c2', 'stopped')]);
  assert.deepEqual(kinds(last()?.list), []);
});

test('アーカイブとゴミ箱の会話と、引き継いだ前の会話は数えない', () => {
  const { att, last } = setup();
  att.view(doc(), () => false);
  att.update(['a1', 't1', 'h1'].map((id) => conv(id, 'working')));
  att.update(['a1', 't1', 'h1'].map((id) => conv(id, 'idle')));
  assert.equal(last()?.summary.needs, 3);
  att.update([conv('a1', 'stopped', { place: 'archive' }), conv('t1', 'stopped', { place: 'trash' }), conv('h1', 'stopped'), conv('h2', 'starting', { origin: { conversation: 'h1', at: '', kind: 'handover' } })]);
  assert.deepEqual(kinds(last()?.list), []);
});

test('届かなかった送信は知らせ、見ても残り、片付けると消える。エラーより先に出す', () => {
  const notices: Notice[] = [];
  let needs: AttentionList['needs'] = [];
  const att = createAttention({ notify: (n) => notices.push(n), publish: ({ list }) => (needs = list.needs) });
  const lost = [{ clientId: 'k1', reason: 'PATH に claude が\n見つかりません' }];
  att.update([conv('c1', 'working', { title: '調査' })]);
  att.update([conv('c1', 'failed', { title: '調査', undelivered: lost })]);
  assert.deepEqual(notices, [{ conversation: 'c1', kind: 'undelivered', title: '調査', body: 'PATH に claude が 見つかりません（発言が届きませんでした）' }]);
  assert.deepEqual(needs.map((n) => n.kind), ['undelivered']);
  att.view(doc(), () => true);
  att.update([conv('c1', 'working', { title: '調査', undelivered: lost })]);
  assert.equal(att.kindOf('c1'), 'undelivered');
  assert.equal(notices.length, 1);
  att.update([conv('c1', 'idle', { title: '調査' })]);
  assert.equal(att.kindOf('c1'), undefined);
});

test('要対応の葉は、見えているものを先に選ぶ', () => {
  const d = doc();
  assert.equal(inboxLeaf(d), undefined);
  d.nodes.d = { ...leaf('d'), app: 'inbox' };
  assert.equal(inboxLeaf(d), 'd');
  d.nodes.b = { ...leaf('b'), app: 'inbox' };
  assert.equal(inboxLeaf(d), 'b');
});

test('要対応の葉は今のデスクトップの右下に開き、狭いデスクトップでは左上からはみ出さない', () => {
  const rectIn = (width: number, height: number): unknown => {
    const d = doc();
    const root = d.nodes.r1;
    if (root?.kind === 'container') root.props = { ...root.props, area: { width, height } } as typeof root.props;
    const a = openInboxAction(d);
    return a.type === 'open' && a.to.kind === 'float' ? [a.to.parent, a.to.rect] : undefined;
  };
  assert.deepEqual(rectIn(1200, 800), ['r1', { x: 544, y: 424, width: 640, height: 360 }]);
  assert.deepEqual(rectIn(500, 300), ['r1', { x: 16, y: 16, width: 640, height: 360 }]);
});

/** 会話 c1 を、見えている「差分」の葉 b だけが指している（会話の葉 a はタブの奥）。 */
const docWithReview = (): LayoutDoc => {
  const d = doc();
  d.nodes.b = { id: 'b', kind: 'leaf', app: 'review', intent: { action: 'view', type: 'review', target: 'c1' } };
  return d;
};

test('同じ会話の「差分」の葉を見ていても、返答の終わりを知らせ、要対応に載せ、印は会話の葉に付ける', () => {
  const { att, notices, last } = setup();
  att.view(docWithReview(), (l) => l === 'b');
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.deepEqual(notices.map((n) => [n.conversation, n.kind]), [['c1', 'done']]);
  assert.deepEqual(kinds(last()?.list), [['c1', 'done']]);
  assert.deepEqual(last()?.marks, { a: { alert: true } });
});

test('知らせから飛ぶ先は会話の葉で、「差分」の葉しか無ければ無いものとして開かせる', () => {
  const d = docWithReview();
  assert.equal(targetLeaf(d, 'c1'), 'a');
  d.nodes.a = leaf('a');
  assert.equal(targetLeaf(d, 'c1'), undefined);
});

const asked = (conversation: string, id = `r-${conversation}`): ReviewRequest => ({ id, conversation, context: 'k', summary: '検索を直した。\n並び順を見てほしい', base: 'branch', at: 7 });

test('ターンの途中でレビューを頼まれたら知らせ、続くターンの終わりは重ねて知らせない。次のターンの終わりは知らせる', () => {
  const { att, notices, last } = setup();
  att.view(doc(), () => false);
  att.reviews([]);
  att.update([conv('c1', 'working', { title: '検索' })]);
  att.reviews([asked('c1')]);
  assert.deepEqual(notices, [{ conversation: 'c1', kind: 'review', title: '検索', body: '検索を直した。 並び順を見てほしい（レビューの依頼）' }]);
  assert.deepEqual(last()?.marks, { a: { state: 'working', alert: true } });
  assert.deepEqual(last()?.summary, { working: 1, waiting: 0, alert: 1, needs: 1 });
  assert.deepEqual(last()?.list.working, []);
  att.update([conv('c1', 'idle', { title: '検索' })]);
  assert.equal(notices.length, 1);
  assert.deepEqual(kinds(last()?.list), [['c1', 'review']]);
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.deepEqual(notices.map((n) => n.kind), ['review', 'done']);
});

test('頼まれたレビューは見ても残り、答えると消える。初めに受けた頼みは知らせずに数える', () => {
  const { att, notices, last } = setup();
  att.view(doc(), (l) => l === 'a');
  att.reviews([asked('c1'), asked('c2')]);
  att.update([conv('c1', 'idle'), conv('c2', 'idle')]);
  assert.deepEqual(kinds(last()?.list), [['c1', 'review'], ['c2', 'review']]);
  assert.equal(last()?.list.needs[0]?.at, 7);
  assert.equal(notices.length, 0);
  att.reviews([asked('c2')]);
  assert.deepEqual(kinds(last()?.list), [['c2', 'review']]);
  assert.equal(att.kindOf('c2'), 'review');
  assert.equal(att.kindOf('c1'), undefined);
});

test('答え待ちとエラーは、頼まれたレビューより先に出す。片付けた会話の頼みは数えず、戻すと出る', () => {
  const { att, last } = setup();
  att.view(doc(), () => false);
  att.update([conv('c1', 'working'), conv('c2', 'working')]);
  att.reviews([asked('c1'), asked('c2')]);
  att.update([conv('c1', 'waiting', { pending: [perm('p')] }), conv('c2', 'failed')]);
  assert.deepEqual(kinds(last()?.list), [['c1', 'waiting'], ['c2', 'failed']]);
  att.update([conv('c1', 'idle'), conv('c2', 'stopped', { place: 'archive' })]);
  assert.deepEqual(kinds(last()?.list), [['c1', 'review']]);
  assert.equal(att.kindOf('c2'), undefined);
  att.update([conv('c1', 'idle'), conv('c2', 'stopped')]);
  assert.deepEqual(kinds(last()?.list).map(([id]) => id), ['c1', 'c2']);
});

test('レビューからは差分の葉へ、ほかの知らせからは会話の葉へ飛ぶ', () => {
  const d = doc();
  assert.equal(reviewLeaf(d, 'c1'), undefined);
  d.nodes.b = { ...leaf('b', 'c1'), app: 'review' };
  assert.equal(reviewLeaf(d, 'c1'), 'b');
  assert.equal(targetLeaf(d, 'c1'), 'a');
});

test('レビューの頼みと、続くターンの終わりは、「差分」の葉を見れば見たことになる。次のターンの終わりは会話を見るまで残る', () => {
  const { att, notices, last } = setup();
  const d = docWithReview();
  att.view(d, () => false);
  att.reviews([]);
  att.update([conv('c1', 'working')]);
  att.reviews([asked('c1')]);
  att.update([conv('c1', 'idle')]);
  assert.deepEqual(last()?.marks, { a: { alert: true }, b: { alert: true } });
  att.view(d, (l) => l === 'b');
  assert.deepEqual(last()?.marks, {});
  att.update([conv('c1', 'working')]);
  att.update([conv('c1', 'idle')]);
  assert.deepEqual(notices.map((n) => n.kind), ['review', 'done']);
  assert.deepEqual(last()?.marks, { a: { alert: true } });
});

test('件数の説明は、数える種類をどれも挙げる', () => {
  assert.equal(needsHelp(), '答え待ち、送信の失敗、エラー、レビューの依頼、見ていない返答のある会話の数');
});

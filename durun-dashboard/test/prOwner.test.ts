import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actsFor, newReviews, ownerOf, owns, REVIEW_QUIET_MS, type AuthoredPr } from '../server/prOwner.ts';

const PR = 'https://github.com/acme/web/pull/12';
const task = (status: 'pending' | 'in_progress' | 'completed') => ({ id: '1', subject: '#12', status, createdAt: 0, ticket: PR });

test('同じ PR をバッジにするセッションが 2 つあっても、担当は 1 つに決まる', () => {
  const sessions = {
    impl: { id: 'impl', authoredPrs: [PR] },
    triage: { id: 'triage', agentTasks: [task('in_progress')] },
  };
  assert.equal(ownerOf(PR, sessions), 'impl');
  assert.equal(ownerOf(PR, sessions, { [PR]: 'triage' }), 'triage');
  assert.equal(ownerOf(PR, sessions, { [PR]: '' }), undefined);
});

test('作成者がアーカイブされたら、PR をタスクにしたセッションへ移り、作業中を先にする', () => {
  const sessions = {
    impl: { id: 'impl', authoredPrs: [PR], archived: true },
    done: { id: 'done', agentTasks: [task('completed')] },
    working: { id: 'working', agentTasks: [task('in_progress')] },
  };
  assert.equal(ownerOf(PR, sessions), 'working');
  assert.equal(ownerOf(PR, { impl: sessions.impl }), undefined);
  // 人間が決めた担当がアーカイブされたら、決め方どおりの候補に戻る。
  assert.equal(ownerOf(PR, sessions, { [PR]: 'impl' }), 'working');
});

test('owns は、人間が決めた担当・作成者・タスクのどれで決まっても、ownerOf と同じ担当になる', () => {
  const sessions = {
    impl: { id: 'impl', authoredPrs: [PR] },
    triage: { id: 'triage', agentTasks: [task('in_progress')] },
    other: { id: 'other' },
  };
  const { triage, other } = sessions;
  for (const [all, overrides] of [[sessions, {}], [sessions, { [PR]: 'other' }], [sessions, { [PR]: '' }], [{ triage, other }, {}]] as const) {
    for (const s of Object.values(all)) assert.equal(owns(s, PR, all, overrides), ownerOf(PR, all, overrides) === s.id);
  }
});

test('担当が任せた子孫は担当と同じく進めてよい', () => {
  const sessions = { owner: { id: 'owner' }, child: { id: 'child', parent: 'owner' }, other: { id: 'other' } };
  assert.equal(actsFor('child', 'owner', sessions), true);
  assert.equal(actsFor('other', 'owner', sessions), false);
});

test('知らせるのは、見張りを始めた後の、まだ知らせていない、自分以外のレビューで、静まってから', () => {
  const now = 1_000_000;
  const review = (id: string, author: string, at: number) => ({ id, state: 'COMMENTED', body: '', url: '', submittedAt: at, author, bot: false });
  const pr: AuthoredPr = { url: PR, number: 12, title: 't', reviews: [review('old', 'bob', 10), review('seen', 'bob', 500), review('mine', 'me', 600), review('new', 'bob', 700)] };
  assert.deepEqual(newReviews(pr, ['seen'], 100, 'me', now).map((r) => r.id), ['new']);
  assert.deepEqual(newReviews(pr, ['seen'], 100, 'me', 700 + REVIEW_QUIET_MS - 1), []);
});

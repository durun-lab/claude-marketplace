import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTasks, addTasksUnder, changeTask, delegateTask, moveDelegatedSteps, listTasks, queryTasks, updateTask, viewTasks, withLiveRoot, unfinishedTasksReason } from '../server/agentTasks.ts';
import type { AgentTask } from '../shared/types.ts';

test('タスクは通し番号で登録し、状態と内容を変えて消せ、一覧は既定で完了していないものだけを返す', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  assert.equal(addTasks(owner, ['  ', { subject: '' }]).isError, true);
  assert.equal(addTasks(owner, ['調べる', { subject: '直す' }, { subject: '確かめる' }]).text, '登録しました。\n- 1 [未着手] 調べる\n- 2 [未着手] 直す\n- 3 [未着手] 確かめる');
  assert.equal(changeTask(owner, '1', { status: 'completed' }).text, '更新しました。');
  changeTask(owner, '2', { status: 'in_progress', subject: 'テストを足して直す' });
  assert.equal(changeTask(owner, '2', { status: 'done' }).isError, true);
  assert.equal(changeTask(owner, '9', { status: 'completed' }).isError, true);
  assert.equal(listTasks(owner).text, '- 2 [作業中] テストを足して直す\n- 3 [未着手] 確かめる');
  assert.equal(listTasks(owner, { status: ['pending', 'in_progress', 'completed'] }).text.split('\n').length, 3);
  // 消したタスクの番号は使い直さない。
  changeTask(owner, '3', { status: 'deleted' });
  assert.equal(addTasks(owner, ['見直す']).text, '登録しました。\n- 4 [未着手] 見直す');
  changeTask(owner, '2', { status: 'completed' });
  changeTask(owner, '4', { status: 'completed' });
  assert.equal(listTasks(owner).text, '条件に合うタスクはありません。');
});

test('下の手順が終わっていないタスクは完了にしない', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  addTasks(owner, ['直す', { subject: '手順', parent: '#1' }]);
  assert.match(updateTask(owner, '1', {}, { status: 'completed' }).text, /2 手順 が終わっていません/);
  updateTask(owner, '2', {}, { status: 'completed' });
  assert.equal(updateTask(owner, '1', {}, { status: 'completed' }).text, '更新しました。');
});

test('タスクの詳細は、説明と、登録・着手・完了の時刻を覚え、未着手に戻すと着手と完了の時刻を忘れる', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  addTasks(owner, [{ subject: '直す', description: 'テストが通るまで' }], { now: 100 });
  const task = (): AgentTask | undefined => owner.agentTasks?.[0];
  assert.deepEqual(task(), { id: '1', subject: '直す', description: 'テストが通るまで', status: 'pending', createdAt: 100 });
  // 一覧には説明を載せない。
  assert.equal(listTasks(owner).text, '- 1 [未着手] 直す');
  changeTask(owner, '1', { status: 'in_progress' }, 200);
  changeTask(owner, '1', { status: 'in_progress', description: '型も直す' }, 250);
  changeTask(owner, '1', { status: 'completed' }, 300);
  assert.deepEqual([task()?.startedAt, task()?.completedAt, task()?.description], [200, 300, '型も直す']);
  changeTask(owner, '1', { status: 'pending', description: '' }, 400);
  assert.deepEqual([task()?.startedAt, task()?.completedAt, task()?.description], [undefined, undefined, undefined]);
});

test('待つタスクは、同じ呼び出しの #n と既存の id で登録し、輪になる待ち合いと無い id を断り、消したタスクは待つのをやめる', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  addTasks(owner, ['設計する']);
  assert.equal(
    addTasks(owner, [{ subject: '実装する', blocked_by: ['1'] }, { subject: 'テストする', blocked_by: ['#1'] }, { subject: '見直す', blocked_by: ['#1', '#2'] }]).text,
    '登録しました。\n- 2 [未着手] 実装する（1 を待つ）\n- 3 [未着手] テストする（2 を待つ）\n- 4 [未着手] 見直す（2・3 を待つ）',
  );
  assert.equal(addTasks(owner, [{ subject: 'x', blocked_by: ['9'] }]).isError, true);
  assert.equal(owner.agentTasks?.length, 4);
  // 1 が 4 を待つと、4 → 3 → 2 → 1 → 4 の輪になる。
  assert.match(changeTask(owner, '1', { addBlockedBy: ['4'] }).text, /輪になります/);
  changeTask(owner, '1', { status: 'completed' });
  assert.equal(listTasks(owner).text, '- 2 [未着手] 実装する\n- 3 [未着手] テストする（2 を待つ）\n- 4 [未着手] 見直す（2・3 を待つ）');
  changeTask(owner, '4', { removeBlockedBy: ['2'] });
  changeTask(owner, '3', { status: 'deleted' });
  assert.deepEqual(owner.agentTasks?.map((t) => [t.id, t.blockedBy]), [['1', undefined], ['2', ['1']], ['4', []]]);
});

test('チケットのタスクは題を省くとチケットの名前にし、手順は parent で親の下に置き、輪になる親子と無い親を断る', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  const ticketOf = (t: string) => (/^CATS-\d+$/.test(t) ? { url: `https://jira.example.com/browse/${t}`, label: t } : undefined);
  assert.match(addTasks(owner, [{ ticket: 'not a ticket' }], { ticketOf }).text, /ticket（not a ticket）は/);
  assert.equal(
    addTasks(owner, [{ ticket: 'CATS-1' }, { subject: '調べる', parent: '#1' }, { subject: '直す', parent: '#1', blocked_by: ['#2'] }], { ticketOf }).text,
    '登録しました。\n- 1 [未着手] CATS-1\n- 2 [未着手] 調べる\n- 3 [未着手] 直す（2 を待つ）',
  );
  assert.deepEqual(owner.agentTasks?.map((t) => [t.id, t.ticket, t.parent]), [['1', 'https://jira.example.com/browse/CATS-1', undefined], ['2', undefined, '1'], ['3', undefined, '1']]);
  assert.match(changeTask(owner, '1', { parent: '3' }).text, /輪になります/);
  assert.match(changeTask(owner, '2', { parent: '9' }).text, /見つかりません/);
  changeTask(owner, '3', { parent: '' });
  changeTask(owner, '1', { status: 'deleted' });
  assert.deepEqual(owner.agentTasks?.map((t) => [t.id, t.parent]), [['2', undefined], ['3', undefined]]);
});

test('タスクを子セッションに任せると、子セッションのルートのタスクになり、子の登録はその下に入り、ルートの実体は親のタスクになる', () => {
  const parent: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number } = { id: 'p' };
  const child: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number; rootTask?: string } = { id: 'c' };
  addTasks(parent, [{ subject: '移行する', description: '手順書どおりに' }], { now: 100 });
  assert.equal(delegateTask(parent, '9', child).isError, true);
  delegateTask(parent, '1', child, 200);
  assert.deepEqual(parent.agentTasks?.[0], { id: '1', subject: '移行する', description: '手順書どおりに', status: 'in_progress', createdAt: 100, updatedAt: 200, startedAt: 200, delegatedTo: 'c' });
  assert.deepEqual(child.agentTasks?.[0]?.delegatedFrom, { session: 'p', task: '1' });
  addTasks(child, ['準備する', { subject: '外に置く', parent: '' }]);
  assert.deepEqual(child.agentTasks?.map((t) => t.parent), [undefined, '1', '1']);
  const sessions = { p: parent, c: child };
  // 子の手順が残っている間は、子も親もルートを完了にできない。
  assert.match(updateTask(child, '1', sessions, { status: 'completed' }, 250).text, /2 準備する、3 外に置く が終わっていません/);
  assert.equal(updateTask(parent, '1', sessions, { status: 'completed' }, 250).isError, true);
  updateTask(child, '2', sessions, { status: 'completed' }, 260);
  updateTask(child, '3', sessions, { status: 'completed' }, 260);
  // 子がルートを完了にすると、親のタスクが完了になる。
  updateTask(child, '1', sessions, { status: 'completed' }, 300);
  assert.deepEqual([parent.agentTasks?.[0]?.status, parent.agentTasks?.[0]?.completedAt, parent.agentTasks?.[0]?.updatedAt], ['completed', 300, 300]);
  // 親がタスクを戻して書き直すと、子のルートにもそのまま見える。
  changeTask(parent, '1', { status: 'in_progress', subject: '移行して確かめる' }, 400);
  assert.deepEqual([withLiveRoot(child, sessions)[0]?.status, withLiveRoot(child, sessions)[0]?.subject], ['in_progress', '移行して確かめる']);
  assert.equal(listTasks({ ...child, agentTasks: withLiveRoot(child, sessions) }).text.split('\n')[0], '- 1 [作業中] 移行して確かめる（下に 2 件）');
  // 親の画面では、子の手順が任せたタスクの下に並ぶ。
  assert.deepEqual(viewTasks(parent, sessions).map((t) => [t.id, t.parent, t.subject]), [['1', undefined, '移行して確かめる'], ['1/2', '1', '準備する'], ['1/3', '1', '外に置く']]);
  // ルートを消した後の登録は、いちばん外に置く。
  changeTask(child, '1', { status: 'deleted' });
  addTasks(child, ['後片付け']);
  assert.equal(child.agentTasks?.at(-1)?.parent, undefined);
});

test('起動済みの子セッションにも後からタスクを任せられ、子が登録していた親の無いタスクはルートの下に入り、任されたタスクを持つ子にはほかを結ばない', () => {
  const parent: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number } = { id: 'p' };
  const child: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number; rootTask?: string } = { id: 'c' };
  addTasks(parent, ['調べる', '直す']);
  addTasks(child, ['読む', { subject: '細かく読む', parent: '#1' }]);
  assert.equal(delegateTask(parent, '1', child).text, '任せました。');
  assert.deepEqual(child.agentTasks?.map((t) => [t.id, t.parent]), [['3', undefined], ['1', '3'], ['2', '1']]);
  assert.equal(child.rootTask, '3');
  assert.equal(parent.agentTasks?.[0]?.delegatedTo, 'c');
  assert.match(delegateTask(parent, '2', child).text, /すでに「調べる」を任されています/);
  addTasks(child, ['まとめる']);
  assert.equal(child.agentTasks?.at(-1)?.parent, '3');
});

test('list_tasks は状態・チケット・深さで絞り、既定は外の階層の未完了だけで、下の手順の数を添え、fields で項目を JSON で返す', () => {
  const owner: { agentTasks?: AgentTask[]; agentTaskSeq?: number } = {};
  addTasks(owner, [{ subject: 'PR を進める', ticket: 'https://github.com/o/r/pull/12' }, { subject: '直す', parent: '#1' }, { subject: '確かめる', parent: '#2' }, '別の作業', { subject: '課題', ticket: 'https://example.atlassian.net/browse/WEB-7' }], { ticketOf: (t) => ({ url: t, label: t }) });
  changeTask(owner, '4', { status: 'completed' });
  assert.equal(listTasks(owner).text, '- 1 [未着手] PR を進める（下に 1 件）\n- 5 [未着手] 課題');
  assert.equal(listTasks(owner, { depth: 3 }).text, '- 1 [未着手] PR を進める（下に 1 件）\n  - 2 [未着手] 直す（下に 1 件）\n    - 3 [未着手] 確かめる\n- 5 [未着手] 課題');
  assert.deepEqual(queryTasks(owner.agentTasks ?? [], { ticket: '#12', depth: 2 }).map((t) => t.id), ['1', '2']);
  assert.deepEqual(queryTasks(owner.agentTasks ?? [], { ticket: 'web-7' }).map((t) => t.id), ['5']);
  assert.deepEqual(queryTasks(owner.agentTasks ?? [], { ticket: '1' }).map((t) => t.id), []);
  assert.deepEqual(queryTasks(owner.agentTasks ?? [], { status: ['completed'] }).map((t) => t.id), ['4']);
  assert.equal(listTasks(owner, { ticket: '12', fields: ['ticket', 'children'] }).text, '{"id":"1","subject":"PR を進める","status":"pending","ticket":"https://github.com/o/r/pull/12","children":1}');
});

test('親セッションは、子セッションに任せたタスクの下の手順を「任せたタスクの id/子の id」で変えられ、子の外のタスクは待たせない', () => {
  const parent: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number } = { id: 'p' };
  const child: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number; rootTask?: string } = { id: 'c' };
  addTasks(parent, ['移行する', '別の作業']);
  delegateTask(parent, '1', child);
  addTasks(child, ['準備する', '流す']);
  const sessions = { p: parent, c: child };
  assert.equal(updateTask(parent, '1/2', sessions, { status: 'in_progress', subject: '準備を整える' }).text, '更新しました。');
  assert.deepEqual([child.agentTasks?.[1]?.status, child.agentTasks?.[1]?.subject], ['in_progress', '準備を整える']);
  updateTask(parent, '1/3', sessions, { addBlockedBy: ['1/2'] });
  assert.deepEqual(child.agentTasks?.[2]?.blockedBy, ['2']);
  assert.equal(updateTask(parent, '1/3', sessions, { addBlockedBy: ['2'] }).isError, true);
  assert.equal(updateTask(parent, '2/1', sessions, { status: 'completed' }).isError, true);
  updateTask(parent, '1/3', sessions, { status: 'deleted' });
  assert.deepEqual(viewTasks(parent, sessions).map((t) => t.id), ['1', '1/2', '2']);
});

test('親セッションは、子セッションに任せたタスクの下に、子セッションのタスクとして登録できる', () => {
  const parent: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number } = { id: 'p' };
  const child: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number; rootTask?: string } = { id: 'c' };
  addTasks(parent, ['移行する', '別の作業']);
  delegateTask(parent, '1', child);
  const sessions = { p: parent, c: child };
  assert.equal(addTasksUnder(parent, [{ subject: '準備する', parent: '1' }, { subject: '流す', parent: '1', blocked_by: ['#1'] }], sessions).text, '登録しました。\n- 1/2 [未着手] 準備する\n- 1/3 [未着手] 流す（1/2 を待つ）');
  assert.deepEqual(child.agentTasks?.map((t) => [t.id, t.parent]), [['1', undefined], ['2', '1'], ['3', '1']]);
  addTasksUnder(parent, [{ subject: '細かく準備する', parent: '1/2' }], sessions);
  assert.equal(child.agentTasks?.at(-1)?.parent, '2');
  assert.equal(addTasksUnder(parent, [{ subject: '混ぜる', parent: '1' }, '外のタスク'], sessions).isError, true);
  assert.equal(addTasksUnder(parent, ['自分のタスク'], sessions).text, '登録しました。\n- 3 [未着手] 自分のタスク');
});

test('子セッションに任せたタスクの下に親が置いた手順は、子セッションの手順へ移し、親子のどちらの画面にも同じものを並べる', () => {
  const parent: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number } = { id: 'p' };
  const child: { id: string; agentTasks?: AgentTask[]; agentTaskSeq?: number; rootTask?: string } = { id: 'c' };
  addTasks(parent, ['移行する', '別の作業']);
  delegateTask(parent, '1', child);
  addTasks(child, ['子の手順']);
  // 親から子の下へ登録できる前に、親のタスクとして置かれた手順。
  parent.agentTasks?.push({ id: '3', subject: '親が置いた手順', status: 'pending', parent: '1' }, { id: '4', subject: 'その下', status: 'pending', parent: '3', blockedBy: ['3'] });
  parent.agentTasks?.find((t) => t.id === '2')?.blockedBy?.push('3');
  const sessions = { p: parent, c: child };
  assert.equal(moveDelegatedSteps(parent, sessions), true);
  assert.deepEqual(parent.agentTasks?.map((t) => t.id), ['1', '2']);
  assert.deepEqual(child.agentTasks?.map((t) => [t.id, t.parent, t.blockedBy]), [['1', undefined, undefined], ['2', '1', undefined], ['3', '1', undefined], ['4', '3', ['3']]]);
  assert.deepEqual(viewTasks(parent, sessions).map((t) => t.id), ['1', '1/2', '1/3', '1/4', '2']);
  assert.equal(moveDelegatedSteps(parent, sessions), false);
  // 親が自分のタスクの親を、任せたタスクに付け替えても移す。
  updateTask(parent, '2', sessions, { parent: '1' });
  assert.deepEqual([parent.agentTasks?.map((t) => t.id), child.agentTasks?.at(-1)?.subject], [['1'], '別の作業']);
});

test('作業中のタスクを残して止まると 1 回だけ差し戻し、止まり直すと通す', () => {
  const tasks = [
    { id: '1', subject: '実装', status: 'in_progress' as const, createdAt: 0 },
    { id: '2', subject: '調査', status: 'completed' as const, createdAt: 0 },
  ];
  assert.match(unfinishedTasksReason(tasks) ?? '', /- 1: 実装/);
  assert.equal(unfinishedTasksReason(tasks, true), undefined);
  assert.equal(unfinishedTasksReason([tasks[1] as (typeof tasks)[number]]), undefined);
  assert.equal(unfinishedTasksReason(undefined), undefined);
});

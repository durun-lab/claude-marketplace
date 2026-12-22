import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDoc, reduce } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc } from '@durun-os/system/types';
import { createOsCalls } from '../src/main/osCalls.ts';

const actor = { conversation: 'c1', context: 'k1' };
type Answer = 'yes' | 'no' | 'busy' | 'late';

/** chat は、呼び手の会話を出している葉。 */
const setup = (o: { answer?: Answer; meanwhile?: LayoutAction } = {}) => {
  let n = 0;
  const asked: string[] = [];
  const applied: LayoutAction['type'][] = [];
  const step = (d: LayoutDoc, a: LayoutAction): LayoutDoc => reduce(d, a, () => `x${++n}`);
  let doc = step(defaultDoc(), { type: 'setApp', leaf: 'chat', app: 'session-chat', intent: { action: 'view', type: 'session-chat', target: 'c1', context: 'k1' } });
  const run = createOsCalls({
    doc: () => doc,
    apply: (a) => {
      applied.push(a.type);
      doc = step(doc, a);
    },
    ask: async (text) => {
      asked.push(text);
      if (o.meanwhile) doc = step(doc, o.meanwhile);
      return o.answer ?? 'no';
    },
    titleOf: () => '調べもの',
  });
  const open = (type: string) => run({ type: 'open', id: 'r', intent: { action: 'view', type, context: 'k1' }, by: 'c1', behind: true });
  const close = (leaf: string) => run({ type: 'os', id: 'r', sessionId: 's', method: 'close', leaf, actor });
  const go = (desktop: string) => run({ type: 'os', id: 'r', sessionId: 's', method: 'switch-desktop', desktop, actor });
  return { open, close, go, asked, applied, doc: () => doc, apply: (a: LayoutAction) => void (doc = step(doc, a)) };
};
const idOf = (text?: string): string => /葉 (\S+) を開きました/.exec(text ?? '')?.[1] ?? '';

test('開いた窓は会話の隣に入り、自分で閉じると木は元に戻る', async () => {
  const s = setup();
  const before = s.doc();
  const r = await s.open('explorer');
  const id = idOf(r.text);
  const work = s.doc().nodes.work;
  assert.deepEqual(work?.kind === 'container' && work.children, ['chat', id, 'pane1']);
  assert.equal((await s.close(id)).error, undefined);
  assert.deepEqual(Object.keys(s.doc().nodes).sort(), Object.keys(before.nodes).sort());
});

test('会話の窓が今のデスクトップに無ければ、奥に置いたことを返す', async () => {
  const s = setup();
  s.apply({ type: 'ws/switch', id: 'ws2' });
  const r = await s.open('explorer');
  assert.match(r.text ?? '', /奥に置きました/);
  assert.equal(s.doc().windows[0]?.workspace, 'ws2', '人間のデスクトップは替えない');
});

test('最小化した会話の窓の隣に開いたら、見えていないことを返す', async () => {
  const s = setup();
  s.apply({ type: 'minimize', parent: 'desk', child: 'work', on: true });
  assert.match((await s.open('explorer')).text ?? '', /今は見えていません/);
});

test('断る操作では木を変えない', async () => {
  const s = setup();
  assert.match((await s.open('terminal')).error ?? '', /端末/);
  assert.match((await s.close('notes')).error ?? '', /自分が開いた葉と/);
  assert.match((await s.go('ws9')).error ?? '', /ありません/);
  assert.deepEqual([s.applied, s.asked], [[], []]);
});

test('デスクトップは、人間が許したときだけ切り替える', async () => {
  const yes = setup({ answer: 'yes' });
  assert.match((await yes.go('ws2')).text ?? '', /切り替えました/);
  assert.equal(yes.doc().windows[0]?.workspace, 'ws2');
  assert.match(yes.asked[0] ?? '', /調べもの.*デスクトップ 2/);
  for (const [answer, why] of [['no', /断りました/], ['busy', /確かめられません/], ['late', /答えがありません/]] as const) {
    const s = setup({ answer });
    assert.match((await s.go('ws2')).error ?? '', why);
    assert.equal(s.doc().windows[0]?.workspace, 'ws1');
  }
});

test('もう出ているデスクトップは尋ねず、確かめている間に消えたデスクトップは断る', async () => {
  const s = setup({ answer: 'yes', meanwhile: { type: 'ws/remove', id: 'ws2' } });
  assert.match((await s.go('ws1')).text ?? '', /もう出ています/);
  assert.deepEqual(s.asked, []);
  assert.match((await s.go('ws2')).error ?? '', /無くなりました/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ChatState, createChatStore, joinDraft, migrateState } from '../src/chatState.ts';

/** 待ちを手で進める保存値の持ち主。 */
const setup = (initial?: ChatState) => {
  const saved: ChatState[] = [];
  let due: (() => void) | undefined;
  const store = createChatStore(initial, (s) => void saved.push(s), (fn) => ((due = fn), () => void (due = undefined)));
  return { store, saved, tick: () => due?.(), waiting: () => due !== undefined };
};

test('古い版の保存値は、作業フォルダと引き継ぎの追いかけ先を残して読み替える', () => {
  assert.deepEqual(migrateState({ cwd: '/w' }, 2), { cwd: '/w' });
  assert.deepEqual(migrateState({ cwd: '/w', live: 'c1' }, 3), { cwd: '/w', live: 'c1' });
  assert.deepEqual(migrateState({ cwd: '/w', drafts: { c1: { text: '書きかけ', files: ['a.png'] }, c2: { text: 1 } } }, 4), { cwd: '/w', drafts: { c1: { text: '書きかけ', files: ['a.png'] } } });
  assert.equal(migrateState(undefined, 1), undefined);
  // ほかのアプリの保存値のように形が違うものは、版の番号が合っても捨てる。
  assert.equal(migrateState({ items: [], draft: '' }, 2), undefined);
  assert.equal(migrateState(null, 3), undefined);
});

test('書きかけは会話ごとに持ち、打ち終わってから 1 回だけ保存する。空にすると消える', () => {
  const s = setup();
  s.store.setDraft('a', { text: 'あ' });
  s.store.setDraft('a', { text: 'あい' });
  s.store.setDraft('b', { text: 'う' });
  assert.deepEqual(s.saved, []);
  s.tick();
  assert.deepEqual(s.saved, [{ cwd: '', drafts: { a: { text: 'あい' }, b: { text: 'う' } } }]);
  s.store.setDraft('a', { text: '' });
  s.tick();
  assert.deepEqual(s.saved.at(-1), { cwd: '', drafts: { b: { text: 'う' } } });
});

test('葉を止めるときは、待っている分も入った値を返し、後から書かない', () => {
  const s = setup({ cwd: '/w' });
  s.store.setDraft('a', { text: 'あ' });
  assert.deepEqual(s.store.close(), { cwd: '/w', drafts: { a: { text: 'あ' } } });
  assert.equal(s.waiting(), false);
  assert.equal(setup(s.store.get()).store.draftOf('a').text, 'あ');
});

test('戻した本文は書きかけの前に置き、引き継いだ会話へは書きかけを移す', () => {
  assert.equal(joinDraft('あ', ' '), 'あ');
  const s = setup();
  s.store.setDraft('a', { text: '書きかけ' });
  s.store.fill('a', '戻した文');
  assert.equal(s.store.draftOf('a').text, '戻した文\n書きかけ');
  s.store.moveDraft('a', 'b');
  assert.equal(s.store.draftOf('a').text, '');
  assert.equal(s.store.draftOf('b').text, '戻した文\n書きかけ');
});

test('添付は名前だけを保存し、開き直すと付け直しを促す。文を直しても知らせは残り、添え直すと消える', () => {
  const png = { name: 'a.png', mediaType: 'image/png', data: 'AA==' };
  const s = setup();
  s.store.setDraft('a', { text: '見て' }, [png]);
  s.store.setDraft('a', { text: '見てね' });
  assert.deepEqual(s.store.attachmentsOf('a'), [png]);
  assert.deepEqual(s.store.lostOf('a'), []);
  const kept = s.store.close();
  assert.deepEqual(kept, { cwd: '', drafts: { a: { text: '見てね', files: ['a.png'] } } });

  const again = setup(kept).store;
  assert.deepEqual(again.attachmentsOf('a'), []);
  again.setDraft('a', { text: '見て！' });
  assert.deepEqual(again.lostOf('a'), ['a.png']);
  again.setDraft('a', { text: '見て！' }, [png]);
  assert.deepEqual(again.lostOf('a'), []);
  again.moveDraft('a', 'b');
  assert.deepEqual(again.attachmentsOf('b'), [png]);
  assert.deepEqual(again.attachmentsOf('a'), []);
});

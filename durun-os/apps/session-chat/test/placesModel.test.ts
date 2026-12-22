import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation } from '@durun-os/sdk';
import { inView, titleChange, viewOptions } from '../src/placesModel.ts';

const conv = (id: string, place?: Conversation['place']): Conversation => ({ id, title: id, labels: {}, ...(place ? { place } : {}) }) as Conversation;

test('一覧・アーカイブ・ゴミ箱に分け、切り替えに件数を出す', () => {
  const list = [conv('a'), conv('b', 'archive'), conv('c', 'trash'), conv('d', 'archive')];
  assert.deepEqual(inView(list, 'list').map((c) => c.id), ['a']);
  assert.deepEqual(inView(list, 'archive').map((c) => c.id), ['b', 'd']);
  assert.deepEqual(viewOptions(list).map((o) => o.label), ['一覧（1）', 'アーカイブ（2）', 'ゴミ箱（1）']);
});

test('題名は空白をならして保存し、空なら付けた題名を消し、変わらなければ保存しない', () => {
  const named = { title: '私の題名', labels: { 'session-chat.title': '私の題名' } };
  assert.deepEqual(titleChange(named, ' 新しい\n題名 '), { save: true, value: '新しい 題名' });
  assert.deepEqual(titleChange(named, ' '), { save: true });
  assert.deepEqual(titleChange(named, '私の題名'), { save: false });
  assert.deepEqual(titleChange({ title: '自動の題名', labels: {} }, ''), { save: false });
});

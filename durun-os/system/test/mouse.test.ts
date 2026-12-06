import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDoc, reduce, validate } from '../src/layout.ts';
import { DOUBLE_CLICK_MS, isDoubleClick, moveModeOf } from '../src/mouse.ts';
import { collectSchemas, valueOf } from '../src/settings.ts';
import type { Rect } from '@durun-os/sdk';
import type { ContainerNode, FreeProps, LayoutDoc } from '../src/types.ts';

const free = (d: LayoutDoc): FreeProps => (d.nodes.desk as ContainerNode).props as FreeProps;
let n = 0;
const newId = (): string => `x${++n}`;

test('既定は左が整列、右がそのまま動かす。入れ替えると逆になる', () => {
  assert.equal(moveModeOf(0, false), 'arrange');
  assert.equal(moveModeOf(2, false), 'plain');
  assert.equal(moveModeOf(0, true), 'plain');
  assert.equal(moveModeOf(2, true), 'arrange');
});

test('真ん中のボタンなど、割り当ての無いボタンは掴めない', () => {
  assert.equal(moveModeOf(1, false), undefined);
  assert.equal(moveModeOf(1, true), undefined);
});

test('入れ替えの設定はコントロールパネルの「マウス」に出て、既定は左が主ボタン', () => {
  const { schemas, errors } = collectSchemas([]);
  assert.deepEqual(errors, []);
  assert.equal(schemas.get('mouse.primaryButton')?.category, 'mouse');
  assert.equal(valueOf(schemas, {}, 'mouse.primaryButton'), 'left');
  assert.equal(valueOf(schemas, { 'mouse.primaryButton': 'right' }, 'mouse.primaryButton'), 'right');
});

test('ダブルクリックは、同じ対象で間隔と動きが収まるときだけ', () => {
  const a = { key: 'work', time: 1000, x: 100, y: 50 };
  assert.equal(isDoubleClick(undefined, a), false);
  assert.equal(isDoubleClick(a, { ...a, time: 1000 + DOUBLE_CLICK_MS, x: 102 }), true);
  assert.equal(isDoubleClick(a, { ...a, time: 1000 + DOUBLE_CLICK_MS + 1 }), false);
  assert.equal(isDoubleClick(a, { ...a, time: 1200, x: 110 }), false);
  assert.equal(isDoubleClick(a, { ...a, time: 1200, key: 'notes' }), false);
});

test('見出しのダブルクリック（最大化の切り替え）は、2 回で元のサイズに戻る', () => {
  const d0 = defaultDoc();
  const on = reduce(d0, { type: 'maximize', parent: 'desk', child: 'work', on: true }, newId);
  assert.equal(free(on).maximized, 'work');
  const off = reduce(on, { type: 'maximize', parent: 'desk', child: 'work', on: false }, newId);
  assert.equal(free(off).maximized, undefined);
  assert.deepEqual(free(off).rects, free(d0).rects);
  assert.equal(validate(off), undefined);
});

test('そのまま動かす（move）は、動かす窓の矩形だけを変え、隣の窓は寄せない', () => {
  const d0 = defaultDoc();
  const to: Rect = { x: 990, y: 30, width: 960, height: 620 };
  const moved = reduce(d0, { type: 'move', parent: 'desk', child: 'work', rect: to }, newId);
  assert.deepEqual(free(moved).rects.work, to);
  assert.deepEqual(free(moved).rects.notes, free(d0).rects.notes);
  assert.equal(validate(moved), undefined);
});

test('最大化した窓をそのまま動かすと、最大化が解ける', () => {
  const d0 = reduce(defaultDoc(), { type: 'maximize', parent: 'desk', child: 'work', on: true }, newId);
  const moved = reduce(d0, { type: 'move', parent: 'desk', child: 'work', rect: { x: 40, y: 40, width: 500, height: 400 } }, newId);
  assert.equal(free(moved).maximized, undefined);
});

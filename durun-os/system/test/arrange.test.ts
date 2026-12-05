import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Rect } from '@durun-os/sdk';
import { alignRects, fitRects, holeOf, paneZoneAt, resizeLinked } from '../src/arrange.ts';

const AREA = { width: 1200, height: 800 };
const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

test('左右に離れた 2 枚は左右に、上下に離れた 2 枚は上下に並ぶ', () => {
  const side = alignRects(['a', 'b'], { a: r(10, 100, 300, 300), b: r(800, 150, 300, 300) }, AREA);
  assert.deepEqual(side, { a: r(0, 0, 600, 800), b: r(600, 0, 600, 800) });
  const stack = alignRects(['a', 'b'], { a: r(100, 500, 300, 200), b: r(120, 20, 300, 200) }, AREA);
  assert.deepEqual(stack, { a: r(0, 400, 1200, 400), b: r(0, 0, 1200, 400) });
});

test('四隅の 4 枚は 2×2 に、3 枚のうち左に 1 枚なら左 1 列と右 2 段に並ぶ', () => {
  const four = alignRects(['a', 'b', 'c', 'd'], { a: r(0, 0, 200, 200), b: r(900, 0, 200, 200), c: r(0, 600, 200, 200), d: r(900, 600, 200, 200) }, AREA);
  assert.deepEqual(four.d, r(600, 400, 600, 400));
  const three = alignRects(['a', 'b', 'c'], { a: r(0, 300, 300, 200), b: r(900, 0, 300, 200), c: r(900, 600, 300, 200) }, AREA);
  assert.deepEqual(three.a, r(0, 0, 600, 800));
  assert.deepEqual(three.c, r(600, 400, 600, 400));
});

test('整列した枠の仕切りを動かすと、隣の枠も一緒に動く', () => {
  const rects = { a: r(0, 0, 600, 800), b: r(600, 0, 600, 400), c: r(600, 400, 600, 400) };
  const out = resizeLinked(rects, 'a', 'e', 100, 0);
  assert.deepEqual(out.a, r(0, 0, 700, 800));
  assert.deepEqual(out.b, r(700, 0, 500, 400));
  assert.deepEqual(out.c, r(700, 400, 500, 400));
  const h = resizeLinked(rects, 'b', 's', 0, -50);
  assert.deepEqual(h.c, r(600, 350, 600, 450));
  assert.deepEqual(h.a, rects.a, '横の仕切りに触れていない枠は変わらない');
});

test('横並びの枠の下辺は、その枠だけが変わる。両者の境目の近くを掴んだときは一緒に動く', () => {
  const rects = { a: r(0, 0, 600, 800), b: r(600, 0, 600, 800) };
  const alone = resizeLinked(rects, 'a', 's', 0, -100, { x: 300, y: 800 });
  assert.equal(alone.a?.height, 700);
  assert.equal(alone.b?.height, 800);
  const seam = resizeLinked(rects, 'a', 's', 0, -100, { x: 590, y: 800 });
  assert.equal(seam.b?.height, 700);
});

test('整列の中に空きが 1 つだけあれば、その長方形を返す', () => {
  assert.deepEqual(holeOf([r(0, 0, 600, 800), r(600, 0, 600, 400)], AREA), r(600, 400, 600, 400));
  assert.equal(holeOf([r(0, 0, 600, 800)], AREA)?.width, 600);
  assert.equal(holeOf([r(0, 0, 700, 800), r(600, 0, 600, 400)], AREA), undefined, '重なっていたら整列とみなさない');
  assert.equal(holeOf([r(0, 0, 400, 400), r(800, 400, 400, 400)], AREA), undefined, '空きが長方形でない');
  assert.equal(holeOf([], AREA), undefined);
});

test('離れた枠はその枠だけが変わり、隣を最小より小さくはしない', () => {
  const apart = { a: r(0, 0, 400, 400), b: r(600, 0, 400, 400) };
  assert.deepEqual(resizeLinked(apart, 'a', 'e', 50, 0).b, apart.b);
  const tight = resizeLinked({ a: r(0, 0, 600, 800), b: r(600, 0, 600, 800) }, 'a', 'e', 1000, 0);
  assert.equal(tight.b?.width, 160);
});

test('デスクトップの大きさが変わったら、整列した枠だけを伸ばし、共有した辺は共有したまま', () => {
  const rects = { a: r(0, 0, 600, 800), b: r(600, 0, 600, 400), c: r(600, 400, 600, 400), f: r(100, 100, 300, 200) };
  const out = fitRects(rects, ['a', 'b', 'c', 'f'], AREA, { width: 1500, height: 1000 });
  assert.deepEqual(out.a, r(0, 0, 750, 1000));
  assert.deepEqual(out.b, r(750, 0, 750, 500));
  assert.deepEqual(out.c, r(750, 500, 750, 500));
  assert.equal(out.f, undefined, '浮いている枠は動かさない');
  const half = fitRects({ a: r(0, 0, 600, 800) }, ['a'], AREA, { width: 1000, height: 700 });
  assert.deepEqual(half.a, r(0, 0, 500, 700), '左半分に寄せた枠は左半分のまま');
});

test('1 組のタイルの窓の上では、辺の近くはその辺のペイン、内側はタブ', () => {
  const w = r(100, 100, 1000, 500);
  assert.equal(paneZoneAt(w, 150, 350), 'left');
  assert.equal(paneZoneAt(w, 600, 560), 'bottom');
  assert.equal(paneZoneAt(w, 600, 350), 'center');
});

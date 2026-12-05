// 自由配置の枠を、タイルのように扱うための計算。素の TS で、DOM を知らない。
// 整列: 今の配置にいちばん近いグリッドへ並べる。境界: 辺を共有する枠を、タイルの仕切りと同じく一緒に動かす。
import type { Rect } from '@durun-os/sdk';
import { MIN_SIZE } from './containers.ts';

type Size = { width: number; height: number };
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** 辺が同じ線にあるとみなす距離。手で寄せた枠も整列とみなす。 */
const ALIGN_TOL = 6;
/** 総当たりで割り当てる枠の数の上限。これを超えたら近い順に割り当てる。 */
const BRUTE_LIMIT = 6;

const center = (r: Rect, area: Size): [number, number] => [(r.x + r.width / 2) / area.width, (r.y + r.height / 2) / area.height];

/** n 個を k 本に分ける。余りを前の列に寄せる並びと後ろに寄せる並びの両方を返す。 */
const splits = (n: number, k: number): number[][] => {
  const base = Math.floor(n / k);
  const extra = n % k;
  const front = Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
  return extra ? [front, [...front].reverse()] : [front];
};

/** 行（または列）ごとの数から、セルの矩形を作る。byRow なら上から行を積む。 */
const cellsOf = (counts: number[], area: Size, byRow: boolean): Rect[] => {
  const cells: Rect[] = [];
  const bands = counts.length;
  counts.forEach((m, i) => {
    for (let j = 0; j < m; j++) {
      if (byRow) cells.push({ x: (area.width / m) * j, y: (area.height / bands) * i, width: area.width / m, height: area.height / bands });
      else cells.push({ x: (area.width / bands) * i, y: (area.height / m) * j, width: area.width / bands, height: area.height / m });
    }
  });
  return cells;
};

const dist = (a: [number, number], b: [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

const permutations = (n: number): number[][] => {
  if (n <= 1) return [[0]];
  return permutations(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)]));
};

/** 枠の中心とセルの中心の距離の和が小さくなるよう、枠をセルへ割り当てる。 */
const assign = (from: [number, number][], to: [number, number][]): { cost: number; order: number[] } => {
  if (from.length <= BRUTE_LIMIT) {
    let best = { cost: Number.POSITIVE_INFINITY, order: [] as number[] };
    for (const p of permutations(from.length)) {
      const cost = p.reduce((s, cell, i) => s + dist(from[i] as [number, number], to[cell] as [number, number]), 0);
      if (cost < best.cost) best = { cost, order: p };
    }
    return best;
  }
  const pairs = from.flatMap((f, i) => to.map((t, j) => ({ i, j, d: dist(f, t) }))).sort((a, b) => a.d - b.d);
  const order: number[] = [];
  const used = new Set<number>();
  let cost = 0;
  for (const { i, j, d } of pairs) {
    if (order[i] !== undefined || used.has(j)) continue;
    order[i] = j;
    used.add(j);
    cost += d;
  }
  return { cost, order };
};

/** 今の配置にいちばん近いグリッドへ並べた矩形。行ごと・列ごとに数の違うグリッドも候補にする。 */
export const alignRects = (ids: string[], rects: Record<string, Rect>, area: Size): Record<string, Rect> => {
  const n = ids.length;
  if (!n) return {};
  const from = ids.map((id) => center(rects[id] as Rect, area));
  let best: { cost: number; cells: Rect[]; order: number[] } | undefined;
  for (let k = 1; k <= n; k++) {
    for (const byRow of [true, false]) {
      for (const counts of splits(n, k)) {
        const cells = cellsOf(counts, area, byRow);
        const r = assign(from, cells.map((c) => center(c, area)));
        if (!best || r.cost < best.cost - 1e-9) best = { ...r, cells };
      }
    }
  }
  const out: Record<string, Rect> = {};
  ids.forEach((id, i) => {
    const c = (best as { cells: Rect[]; order: number[] }).cells[(best as { order: number[] }).order[i] as number] as Rect;
    out[id] = { x: Math.round(c.x), y: Math.round(c.y), width: Math.round(c.width), height: Math.round(c.height) };
  });
  return out;
};

type Axis = { pos: 'x' | 'y'; len: 'width' | 'height'; cross: 'y' | 'x'; crossLen: 'height' | 'width' };
const AXES: Record<'h' | 'v', Axis> = { v: { pos: 'x', len: 'width', cross: 'y', crossLen: 'height' }, h: { pos: 'y', len: 'height', cross: 'x', crossLen: 'width' } };

const near = (a: number, b: number): boolean => Math.abs(a - b) <= ALIGN_TOL;
const touches = (a: Rect, b: Rect, ax: Axis): boolean => a[ax.cross] <= b[ax.cross] + b[ax.crossLen] + ALIGN_TOL && b[ax.cross] <= a[ax.cross] + a[ax.crossLen] + ALIGN_TOL;

/**
 * 1 本の仕切りを動かす。start の辺（far なら右か下、そうでなければ左か上）と同じ線にあり、つながっている枠の辺を全部 d だけ動かす。
 * どの枠も最小の大きさを割らないよう d を詰める。
 */
const moveLine = (rects: Record<string, Rect>, start: string, far: boolean, d: number, ax: Axis): Record<string, Rect> => {
  const s = rects[start] as Rect;
  const line = far ? s[ax.pos] + s[ax.len] : s[ax.pos];
  const before = new Set<string>(far ? [start] : []);
  const after = new Set<string>(far ? [] : [start]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, r] of Object.entries(rects)) {
      if (before.has(id) || after.has(id)) continue;
      const linked = [...before, ...after].some((k) => touches(r, rects[k] as Rect, ax));
      if (!linked) continue;
      if (near(r[ax.pos] + r[ax.len], line)) before.add(id);
      else if (near(r[ax.pos], line)) after.add(id);
      else continue;
      grew = true;
    }
  }
  let lo = Number.NEGATIVE_INFINITY;
  let hi = Number.POSITIVE_INFINITY;
  for (const id of before) lo = Math.max(lo, MIN_SIZE - (rects[id] as Rect)[ax.len]);
  for (const id of after) hi = Math.min(hi, (rects[id] as Rect)[ax.len] - MIN_SIZE);
  const dd = Math.min(Math.max(d, lo), hi);
  const out = { ...rects };
  for (const id of before) {
    const r = rects[id] as Rect;
    out[id] = { ...r, [ax.len]: line + dd - r[ax.pos] };
  }
  for (const id of after) {
    const r = rects[id] as Rect;
    out[id] = { ...r, [ax.pos]: line + dd, [ax.len]: r[ax.pos] + r[ax.len] - line - dd };
  }
  return out;
};

/** 枠 id の辺 edge を動かした後の、見えている枠全部の矩形。辺を共有する枠がなければ、その枠だけが変わる。 */
export const resizeLinked = (rects: Record<string, Rect>, id: string, edge: Edge, dx: number, dy: number): Record<string, Rect> => {
  let out = rects;
  if (edge.includes('e')) out = moveLine(out, id, true, dx, AXES.v);
  if (edge.includes('w')) out = moveLine(out, id, false, dx, AXES.v);
  if (edge.includes('s')) out = moveLine(out, id, true, dy, AXES.h);
  if (edge.includes('n')) out = moveLine(out, id, false, dy, AXES.h);
  return out;
};

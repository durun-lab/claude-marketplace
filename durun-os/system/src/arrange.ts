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
/** 仕切りに沿って重なっている（触れているだけではない）。 */
const overlaps = (a: Rect, b: Rect, ax: Axis): boolean => a[ax.cross] < b[ax.cross] + b[ax.crossLen] - ALIGN_TOL && b[ax.cross] < a[ax.cross] + a[ax.crossLen] - ALIGN_TOL;
/** 同じ側に並ぶ隣の枠との境目を掴んでいるとみなす距離。境目の近くなら、隣の枠の辺も一緒に動かす。 */
const SEAM_GRAB = 24;

/**
 * 1 本の仕切りを動かす。start の辺（far なら右か下、そうでなければ左か上）と同じ線にあり、仕切りを挟んで向かい合う枠を全部 d だけ動かす。
 * 同じ側に並ぶ隣の枠は、掴んだ位置（grab、仕切りに沿った座標）が両者の境目の近くのときだけ一緒に動かす。
 * どの枠も最小の大きさを割らないよう d を詰める。
 */
const moveLine = (rects: Record<string, Rect>, start: string, far: boolean, d: number, ax: Axis, grab?: number): Record<string, Rect> => {
  const s = rects[start] as Rect;
  const line = far ? s[ax.pos] + s[ax.len] : s[ax.pos];
  type Side = 'before' | 'after';
  const sideOf = (r: Rect): Side | undefined => (near(r[ax.pos] + r[ax.len], line) ? 'before' : near(r[ax.pos], line) ? 'after' : undefined);
  const startSide: Side = far ? 'before' : 'after';
  const side = new Map<string, Side>([[start, startSide]]);
  if (grab !== undefined) {
    for (const [id, r] of Object.entries(rects)) {
      if (id === start || sideOf(r) !== startSide) continue;
      const seam = near(r[ax.cross], s[ax.cross] + s[ax.crossLen]) ? r[ax.cross] : near(r[ax.cross] + r[ax.crossLen], s[ax.cross]) ? s[ax.cross] : undefined;
      if (seam !== undefined && Math.abs(grab - seam) <= SEAM_GRAB) side.set(id, startSide);
    }
  }
  const queue = [...side.keys()];
  while (queue.length) {
    const k = queue.pop() as string;
    for (const [id, r] of Object.entries(rects)) {
      if (side.has(id)) continue;
      const sd = sideOf(r);
      if (!sd || sd === side.get(k) || !overlaps(r, rects[k] as Rect, ax)) continue;
      side.set(id, sd);
      queue.push(id);
    }
  }
  const before = [...side].filter(([, v]) => v === 'before').map(([k]) => k);
  const after = [...side].filter(([, v]) => v === 'after').map(([k]) => k);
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

/**
 * 枠 id の辺 edge を動かした後の、見えている枠全部の矩形。辺を共有する枠がなければ、その枠だけが変わる。
 * grab は掴んだ位置（デスクトップの座標）。同じ側に並ぶ隣の枠は、境目の近くを掴んだときだけ一緒に動く。
 */
export const resizeLinked = (rects: Record<string, Rect>, id: string, edge: Edge, dx: number, dy: number, grab?: { x: number; y: number }): Record<string, Rect> => {
  let out = rects;
  if (edge.includes('e')) out = moveLine(out, id, true, dx, AXES.v, grab?.y);
  if (edge.includes('w')) out = moveLine(out, id, false, dx, AXES.v, grab?.y);
  if (edge.includes('s')) out = moveLine(out, id, true, dy, AXES.h, grab?.x);
  if (edge.includes('n')) out = moveLine(out, id, false, dy, AXES.h, grab?.x);
  return out;
};

/**
 * 整列した枠の中に、空いた長方形が 1 つだけあればそれを返す。枠どうしが重なっている、空きが長方形でない、空きが 2 つ以上あるときは undefined。
 * 枠が 1 つも無いときも undefined（空のデスクトップ全体を空きとはみなさない）。
 */
export const holeOf = (rects: Rect[], area: Size): Rect | undefined => {
  if (!rects.length) return undefined;
  const merge = (vals: number[]): number[] => [...vals].sort((a, b) => a - b).reduce<number[]>((acc, v) => (acc.length && near(acc.at(-1) as number, v) ? acc : [...acc, v]), []);
  const clampX = (v: number): number => Math.min(Math.max(v, 0), area.width);
  const clampY = (v: number): number => Math.min(Math.max(v, 0), area.height);
  const xs = merge([0, area.width, ...rects.flatMap((r) => [clampX(r.x), clampX(r.x + r.width)])]);
  const ys = merge([0, area.height, ...rects.flatMap((r) => [clampY(r.y), clampY(r.y + r.height)])]);
  const coveredBy = (cx: number, cy: number): number => rects.filter((r) => cx > r.x && cx < r.x + r.width && cy > r.y && cy < r.y + r.height).length;
  const empty: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const n = coveredBy(((xs[i] as number) + (xs[i + 1] as number)) / 2, ((ys[j] as number) + (ys[j + 1] as number)) / 2);
      if (n > 1) return undefined;
      if (n === 0) empty.push([i, j]);
    }
  }
  if (!empty.length) return undefined;
  const i0 = Math.min(...empty.map((e) => e[0]));
  const i1 = Math.max(...empty.map((e) => e[0]));
  const j0 = Math.min(...empty.map((e) => e[1]));
  const j1 = Math.max(...empty.map((e) => e[1]));
  if (empty.length !== (i1 - i0 + 1) * (j1 - j0 + 1)) return undefined;
  const hole = { x: xs[i0] as number, y: ys[j0] as number, width: (xs[i1 + 1] as number) - (xs[i0] as number), height: (ys[j1 + 1] as number) - (ys[j0] as number) };
  return hole.width >= MIN_SIZE && hole.height >= MIN_SIZE ? hole : undefined;
};

/** 辺のうち、デスクトップの端か、ほかの枠と向かい合う辺の上にあるものの数。 */
const edgesOnLine = (r: Rect, others: Rect[], area: Size): number => {
  const touch = (ax: Axis, far: boolean): boolean => {
    const line = far ? r[ax.pos] + r[ax.len] : r[ax.pos];
    if (near(line, far ? area[ax.len] : 0)) return true;
    return others.some((o) => near(far ? o[ax.pos] : o[ax.pos] + o[ax.len], line) && overlaps(r, o, ax));
  };
  return [touch(AXES.v, false), touch(AXES.v, true), touch(AXES.h, false), touch(AXES.h, true)].filter(Boolean).length;
};

/**
 * デスクトップの大きさが from から to へ変わったときの矩形。整列した枠（辺の 3 本以上が端かほかの枠の辺の上にある）だけを返す。
 * 辺の座標ごとに同じ式で伸ばすので、共有していた辺は伸ばした後も共有したまま。浮いている枠は動かさない。
 */
export const fitRects = (rects: Record<string, Rect>, ids: string[], from: Size, to: Size): Record<string, Rect> => {
  const fx = (v: number): number => (near(v, from.width) ? to.width : Math.round((v * to.width) / from.width));
  const fy = (v: number): number => (near(v, from.height) ? to.height : Math.round((v * to.height) / from.height));
  const out: Record<string, Rect> = {};
  for (const id of ids) {
    const r = rects[id] as Rect;
    const others = ids.filter((k) => k !== id).map((k) => rects[k] as Rect);
    if (edgesOnLine(r, others, from) < 3) continue;
    const x = fx(r.x);
    const y = fy(r.y);
    out[id] = { x, y, width: fx(r.x + r.width) - x, height: fy(r.y + r.height) - y };
  }
  return out;
};

type Zone4 = 'left' | 'right' | 'top' | 'bottom';
/** 1 組のタイルとして扱う窓の上で、辺からこの割合まではその辺のペイン、内側はタブとして入る。 */
export const PANE_EDGE = 0.3;
export const paneZoneAt = (r: Rect, x: number, y: number): Zone4 | 'center' => {
  const fx = (x - r.x) / r.width;
  const fy = (y - r.y) / r.height;
  const [zone, dist] = Object.entries({ left: fx, right: 1 - fx, top: fy, bottom: 1 - fy }).sort((a, b) => a[1] - b[1])[0] as [Zone4, number];
  return dist < PANE_EDGE ? zone : 'center';
};

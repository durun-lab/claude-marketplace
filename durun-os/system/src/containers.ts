// 並べ方ごとの、子の置き方（props）の扱い。ノードの型を変えずに並べ方を足せるよう、子の出し入れを種類ごとに閉じ込める（Lumino の Layout、tldraw の ShapeUtil）。
import type { Rect } from '@durun-os/sdk';
import type { ContainerLayout, ContainerProps, FreeProps, GridProps, SplitProps, TabsProps } from './types.ts';

export const MIN_SIZE = 160;
export const MIN_RATIO = 0.08;
const CASCADE_STEP = 28;
const CASCADE_BASE = 24;
const DEFAULT_W = 520;
const DEFAULT_H = 380;
const CASCADE_WRAP = 10;
export const MAX_COLS = 6;

export const clampRect = (r: Rect): Rect => ({ x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.max(MIN_SIZE, Math.round(r.width)), height: Math.max(MIN_SIZE, Math.round(r.height)) });

export const cascadeRect = (i: number): Rect => {
  const k = i % CASCADE_WRAP;
  return { x: CASCADE_BASE + k * CASCADE_STEP, y: CASCADE_BASE + k * CASCADE_STEP, width: DEFAULT_W, height: DEFAULT_H };
};

/** rect は free に置く矩形。near は split で比率を分けてもらう隣の子。 */
export type InsertOpts = { rect?: Rect; near?: string };

type Ops<P extends ContainerProps> = {
  /** 子の並びに合う props を作る。prev があれば、合う部分を引き継ぐ。 */
  init: (children: string[], prev?: P) => P;
  /** children はすでに child を index に入れた後の並び。 */
  insert: (p: P, children: string[], child: string, index: number, opts?: InsertOpts) => P;
  remove: (p: P, children: string[], child: string) => P;
  replace: (p: P, from: string, to: string) => P;
  check: (p: P, children: string[]) => string | undefined;
};

const evenRatios = (n: number): number[] => Array.from({ length: n }, () => 1 / n);

const free: Ops<FreeProps> = {
  init: (children, prev) => {
    const rects: Record<string, Rect> = {};
    children.forEach((c, i) => {
      rects[c] = prev?.rects[c] ?? cascadeRect(i);
    });
    const order = [...(prev?.order.filter((c) => children.includes(c)) ?? []), ...children.filter((c) => !prev?.order.includes(c))];
    return { rects, order };
  },
  insert: (p, _children, child, _index, opts) => ({ ...p, rects: { ...p.rects, [child]: clampRect(opts?.rect ?? cascadeRect(p.order.length)) }, order: [...p.order, child] }),
  remove: (p, _children, child) => {
    const { [child]: _, ...rects } = p.rects;
    return { ...p, rects, order: p.order.filter((c) => c !== child), minimized: p.minimized?.filter((c) => c !== child), maximized: p.maximized === child ? undefined : p.maximized };
  },
  replace: (p, from, to) => {
    const { [from]: rect, ...rects } = p.rects;
    const swap = (c: string): string => (c === from ? to : c);
    return { ...p, rects: { ...rects, [to]: rect as Rect }, order: p.order.map(swap), minimized: p.minimized?.map(swap), maximized: p.maximized === from ? to : p.maximized };
  },
  check: (p, children) => (children.some((c) => !p.rects?.[c]) ? '矩形の無い子がある' : undefined),
};

const split: Ops<SplitProps> = {
  init: (children, prev) => ({ dir: prev?.dir ?? 'row', ratios: prev?.ratios.length === children.length ? prev.ratios : evenRatios(children.length) }),
  insert: (p, children, child, index, opts) => {
    // 隣の子（near、無ければ入れた位置の子）の比率を半分に割って渡す。
    const near = opts?.near ? children.filter((c) => c !== child).indexOf(opts.near) : -1;
    const from = near >= 0 ? near : Math.min(index, p.ratios.length - 1);
    const ratios = [...p.ratios];
    if (from < 0) return { ...p, ratios: evenRatios(children.length) };
    const half = (ratios[from] ?? 0) / 2;
    ratios[from] = half;
    ratios.splice(index, 0, half);
    return { ...p, ratios };
  },
  remove: (p, children, child) => {
    const i = children.indexOf(child);
    const ratios = p.ratios.filter((_, j) => j !== i);
    const sum = ratios.reduce((s, r) => s + r, 0) || 1;
    return { ...p, ratios: ratios.map((r) => r / sum) };
  },
  replace: (p) => p,
  check: (p, children) => (p.ratios?.length !== children.length ? '比率の数が子と合わない' : undefined),
};

const tabs: Ops<TabsProps> = {
  init: (children, prev) => ({ active: prev && children.includes(prev.active) ? prev.active : (children[0] ?? '') }),
  insert: (_p, _children, child) => ({ active: child }),
  remove: (p, children, child) => {
    if (p.active !== child) return p;
    const i = children.indexOf(child);
    return { active: children[i + 1] ?? children[i - 1] ?? '' };
  },
  replace: (p, from, to) => (p.active === from ? { active: to } : p),
  check: (p, children) => (children.length && !children.includes(p.active) ? '選んだタブが子に無い' : undefined),
};

const grid: Ops<GridProps> = {
  init: (children, prev) => ({ cols: prev?.cols ?? Math.max(1, Math.ceil(Math.sqrt(children.length))) }),
  insert: (p) => p,
  remove: (p) => p,
  replace: (p) => p,
  check: (p) => (!Number.isInteger(p.cols) || p.cols < 1 || p.cols > MAX_COLS ? '列の数が範囲の外' : undefined),
};

const OPS: Record<ContainerLayout, Ops<never>> = { free, split, tabs, grid } as unknown as Record<ContainerLayout, Ops<never>>;

/** 並べ方の種類に合う扱いを返す。props の型は種類で決まるので、ここで一度だけ広げる。 */
export const opsOf = (layout: ContainerLayout): Ops<ContainerProps> => OPS[layout] as unknown as Ops<ContainerProps>;

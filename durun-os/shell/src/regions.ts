// デスクトップの上で、掴んだ窓をどこへ置くかを決める。
// 判定は「掴んでいる窓が無いとしたときの配置」で行う。描いている組み替え後の配置に引きずられないようにするため。
// 窓の上は、ピラミッドを上から見た形に分ける。中央の四角は重ねる。上下左右の 4 領域は外側と内側に分け、
// 外側は別の窓として並べ（相手の窓を半分にする）、内側は同じ窓の中のペインとして並べる。
import type { Rect } from '@durun-os/sdk';
import { EMPTY_APP, type FreeProps, holeOf, type LayoutAction, type LayoutDoc, PANE_EDGE, parentOf, type Zone, within } from '@durun-os/system';
import { outerWin, rootOf } from './ctx.ts';
import { keepGrabbable, type Size } from './drag.ts';

/** 窓の辺からの距離（窓の大きさに対する割合）。これより近ければ外側の帯、次の値より近ければ内側の帯、残りが中央。 */
const OUTER = 0.15;
const INNER = PANE_EDGE;
/** 外へ出した窓は 1 組のタイルなので、別の窓として並べる帯を持たず、辺は全部ペインにする。 */
const outerBand = (): number => (outerWin() ? 0 : OUTER);
/** 何もない背景で、デスクトップの端からこの距離（と、その外へ行き過ぎた所）では半分に寄せる。 */
const DESK_SNAP = 32;
/** 空きを辺と真ん中に分ける割合。葉へ置くときと同じ。 */
const HOLE_EDGE = 0.28;

type Box = { id: string; frame: string; rect: DOMRect };
/** ドラッグを始めたとき（まだ組み替える前）の、葉とタブの列の位置。窓の位置は木から取る。 */
export type Snapshot = { root: string; area: DOMRect; leaves: Box[]; tabbars: Box[] };

export type Region =
  | { kind: 'ws'; id: string; el: HTMLElement }
  | { kind: 'tabs'; target: string; rect: DOMRect }
  | { kind: 'frame'; frame: string; rect: Rect; band: 'outer' | 'inner' | 'center'; zone: Zone; leaf?: string }
  | { kind: 'hole'; rect: Rect; zone: Zone }
  | { kind: 'desk'; snap?: Zone };

export const takeSnapshot = (doc: LayoutDoc, node: string): Snapshot | undefined => {
  const root = rootOf(doc);
  if (!root) return undefined;
  const desk = document.querySelector<HTMLElement>(`[data-drop="free"][data-node="${root}"]`);
  if (!desk) return undefined;
  const leaves: Box[] = [];
  const tabbars: Box[] = [];
  for (const f of desk.querySelectorAll<HTMLElement>(':scope > [data-frame]')) {
    const frame = f.dataset.frame ?? '';
    const collect = (sel: string, into: Box[]): void => {
      for (const el of f.querySelectorAll<HTMLElement>(sel)) {
        const id = el.dataset.node ?? '';
        // 掴んでいるものとその中身は、無いものとして扱う。
        if (!within(doc, id, node) && !within(doc, node, id)) into.push({ id, frame, rect: el.getBoundingClientRect() });
      }
    };
    collect('[data-drop="leaf"]', leaves);
    collect('[data-drop="tabbar"]', tabbars);
  }
  return { root, area: desk.getBoundingClientRect(), leaves, tabbars };
};

const inside = (r: { left: number; top: number; right: number; bottom: number }, x: number, y: number): boolean => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** ピラミッドを上から見た形で、いちばん近い辺とその距離（割合）。 */
const pyramid = (r: Rect, x: number, y: number): { zone: Zone; dist: number } => {
  const fx = (x - r.x) / r.width;
  const fy = (y - r.y) / r.height;
  const [zone, dist] = Object.entries({ left: fx, right: 1 - fx, top: fy, bottom: 1 - fy }).sort((a, b) => a[1] - b[1])[0] as [Zone, number];
  return { zone, dist };
};

const freeProps = (doc: LayoutDoc, root: string): FreeProps | undefined => {
  const p = doc.nodes[root];
  return p?.kind === 'container' && p.layout === 'free' ? (p.props as FreeProps) : undefined;
};

/** ポインタ（画面の座標）の下の領域。デスクトップの外へ行き過ぎたときは、端の内側に寄せた点で窓を探す。 */
export const regionAt = (doc: LayoutDoc, snap: Snapshot, node: string, x: number, y: number): Region | undefined => {
  for (const el of document.elementsFromPoint(x, y)) {
    const ws = (el as HTMLElement).closest<HTMLElement>('[data-drop="ws"]');
    if (ws) return { kind: 'ws', id: ws.dataset.ws ?? '', el: ws };
  }
  const props = freeProps(doc, snap.root);
  if (!props) return undefined;
  const a = snap.area;
  const size: Size = { width: a.width, height: a.height };
  const px = Math.min(Math.max(x - a.left, 1), a.width - 1);
  const py = Math.min(Math.max(y - a.top, 1), a.height - 1);
  // 手前の窓から探す。掴んでいる窓と最小化した窓は無いものとする。
  const frames = [...props.order].reverse().filter((c) => c !== node && !props.minimized?.includes(c));
  for (const c of frames) {
    const r = props.maximized === c ? { x: 0, y: 0, ...size } : keepGrabbable(props.rects[c] as Rect, size);
    if (!inside({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height }, px, py)) continue;
    const cx = px + a.left;
    const cy = py + a.top;
    const bar = snap.tabbars.find((t) => t.frame === c && inside(t.rect, cx, cy));
    if (bar) return { kind: 'tabs', target: bar.id, rect: bar.rect };
    const { zone, dist } = pyramid(r, px, py);
    const band = dist < outerBand() ? 'outer' : dist < INNER ? 'inner' : 'center';
    const leaf = snap.leaves.filter((l) => l.frame === c && inside(l.rect, cx, cy)).sort((p, q) => p.rect.width * p.rect.height - q.rect.width * q.rect.height)[0]?.id;
    return { kind: 'frame', frame: c, rect: r, band, zone, leaf };
  }
  const others = props.order.filter((c) => c !== node && !props.minimized?.includes(c) && props.maximized !== c);
  const hole = holeOf(others.map((c) => props.rects[c] as Rect), size);
  if (hole && inside({ left: hole.x, top: hole.y, right: hole.x + hole.width, bottom: hole.y + hole.height }, px, py)) {
    const { zone, dist } = pyramid(hole, px, py);
    return { kind: 'hole', rect: hole, zone: dist < HOLE_EDGE ? zone : 'center' };
  }
  const rx = x - a.left;
  const ry = y - a.top;
  const snapZone: Zone | undefined = rx <= DESK_SNAP ? 'left' : rx >= a.width - DESK_SNAP ? 'right' : ry <= DESK_SNAP ? 'top' : ry >= a.height - DESK_SNAP ? 'bottom' : undefined;
  return { kind: 'desk', snap: snapZone };
};

/** 矩形を辺の側で半分にしたもの。真ん中ならそのまま。 */
const halfOf = (r: Rect, zone: Zone): Rect => {
  const w = Math.round(r.width / 2);
  const h = Math.round(r.height / 2);
  if (zone === 'left') return { ...r, width: w };
  if (zone === 'right') return { ...r, x: r.x + r.width - w, width: w };
  if (zone === 'top') return { ...r, height: h };
  if (zone === 'bottom') return { ...r, y: r.y + r.height - h, height: h };
  return r;
};

const OPPOSITE: Record<Zone, Zone> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top', center: 'center' };

export type Grab = { w: number; h: number; ox: number; oy: number };

/** 領域に合うアクション。node が今のデスクトップの窓なら move、それ以外（ペインやタブ）は relocate で窓にする。 */
export const actionFor = (doc: LayoutDoc, snap: Snapshot, node: string, region: Region, g: Grab, x: number, y: number): LayoutAction | undefined => {
  const root = snap.root;
  const own = parentOf(doc, node)?.id === root;
  const place = (rect: Rect): LayoutAction => (own ? { type: 'move', parent: root, child: node, rect } : { type: 'relocate', node, to: { kind: 'float', parent: root, rect } });
  const size: Size = { width: snap.area.width, height: snap.area.height };
  const atPointer = (): LayoutAction => place(keepGrabbable({ x: x - snap.area.left - g.ox, y: y - snap.area.top - g.oy, width: g.w, height: g.h }, size));
  switch (region.kind) {
    case 'tabs':
      return { type: 'relocate', node, to: { kind: 'dock', target: region.target, zone: 'center' } };
    case 'hole':
      return place(halfOf(region.rect, region.zone));
    case 'desk':
      return region.snap ? place(halfOf({ x: 0, y: 0, ...size }, region.snap)) : atPointer();
    case 'frame': {
      const leafNode = region.leaf ? doc.nodes[region.leaf] : undefined;
      if (region.band === 'center') {
        // 中央はタブとして重ねる。ポインタの下のペインとタブにまとめる（空きのペインなら入れ替わる）。
        const target = leafNode?.id ?? region.frame;
        return target === node ? undefined : { type: 'relocate', node, to: { kind: 'dock', target, zone: 'center' } };
      }
      if (region.band === 'outer') {
        // 別の窓として並べる。相手の窓を半分にし、空いた側へ置く。
        return { type: 'batch', actions: [{ type: 'rects', parent: root, rects: { [region.frame]: halfOf(region.rect, OPPOSITE[region.zone]) } }, place(halfOf(region.rect, region.zone))] };
      }
      // 内側: 同じ窓の中のペインとして、ポインタの下のペインのその辺に入る。
      const target = region.leaf ?? region.frame;
      return target === node ? undefined : { type: 'relocate', node, to: { kind: 'dock', target, zone: region.zone } };
    }
    default:
      return undefined;
  }
};

type Pt = [number, number];
const insetCorners = (r: Rect, f: number): Pt[] => {
  const dx = r.width * f;
  const dy = r.height * f;
  return [
    [r.x + dx, r.y + dy],
    [r.x + r.width - dx, r.y + dy],
    [r.x + r.width - dx, r.y + r.height - dy],
    [r.x + dx, r.y + r.height - dy],
  ];
};
const EDGE_CORNERS: Record<Exclude<Zone, 'center'>, [number, number]> = { top: [0, 1], right: [1, 2], bottom: [2, 3], left: [3, 0] };

/** ピラミッドの帯（辺から from〜to の割合）のうち、zone の側の台形。中央なら from の内側の四角。 */
const bandShape = (r: Rect, zone: Zone, from: number, to: number): Pt[] => {
  if (zone === 'center') return insetCorners(r, from);
  const [a, b] = EDGE_CORNERS[zone];
  const outer = insetCorners(r, from);
  const inner = insetCorners(r, to);
  return [outer[a] as Pt, outer[b] as Pt, inner[b] as Pt, inner[a] as Pt];
};

/** 行き先の種類。別の窓として並べる、同じ窓のペインにする、タブとして重ねる。 */
export type Dest = 'window' | 'pane' | 'tabs';
export type Shape = { pts: Pt[]; dest: Dest; active: boolean };

const EDGE_ZONES: Exclude<Zone, 'center'>[] = ['top', 'right', 'bottom', 'left'];

/**
 * マウスが乗っている四角（窓や空き）を、行き先の種類ごとに塗り分ける形（画面の座標）。乗っている領域は active。
 * 窓は外側の帯が別の窓、内側の帯がペイン、中央がタブ。空きは辺も真ん中も別の窓。何もない背景は、寄る端の帯だけ。
 */
export const regionShapes = (region: Region, snap: Snapshot): Shape[] => {
  const off = (pts: Pt[]): Pt[] => pts.map(([x, y]) => [x + snap.area.left, y + snap.area.top]);
  switch (region.kind) {
    case 'tabs': {
      const r = region.rect;
      return [{ pts: [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]], dest: 'tabs', active: true }];
    }
    case 'frame': {
      const r = region.rect;
      const on = (band: 'outer' | 'inner' | 'center', zone: Zone): boolean => region.band === band && (band === 'center' || region.zone === zone);
      return [
        ...EDGE_ZONES.map((z) => ({ pts: off(bandShape(r, z, 0, outerBand())), dest: 'window' as const, active: on('outer', z) })),
        ...EDGE_ZONES.map((z) => ({ pts: off(bandShape(r, z, outerBand(), INNER)), dest: 'pane' as const, active: on('inner', z) })),
        { pts: off(bandShape(r, 'center', INNER, INNER)), dest: 'tabs', active: on('center', 'center') },
      ];
    }
    case 'hole': {
      const r = region.rect;
      return [
        ...EDGE_ZONES.map((z) => ({ pts: off(bandShape(r, z, 0, HOLE_EDGE)), dest: 'window' as const, active: region.zone === z })),
        { pts: off(bandShape(r, 'center', HOLE_EDGE, HOLE_EDGE)), dest: 'window', active: region.zone === 'center' },
      ];
    }
    case 'desk': {
      if (!region.snap || region.snap === 'center') return [];
      const { width: w, height: h } = snap.area;
      const s = DESK_SNAP;
      const strips: Record<Exclude<Zone, 'center'>, Pt[]> = {
        left: [[0, 0], [s, 0], [s, h], [0, h]],
        right: [[w - s, 0], [w, 0], [w, h], [w - s, h]],
        top: [[0, 0], [w, 0], [w, s], [0, s]],
        bottom: [[0, h - s], [w, h - s], [w, h], [0, h]],
      };
      return [{ pts: off(strips[region.snap]), dest: 'window', active: true }];
    }
    default:
      return [];
  }
};

/** 外の窓がドラッグされてきたとき、この窓（1 組のタイル）のどこに入るかを塗る形。辺の帯はペイン、中央はタブ。 */
export const tileShapes = (r: Rect, zone: Zone): Shape[] => [
  ...EDGE_ZONES.map((z) => ({ pts: bandShape(r, z, 0, INNER), dest: 'pane' as const, active: zone === z })),
  { pts: bandShape(r, 'center', INNER, INNER), dest: 'tabs' as const, active: zone === 'center' },
];

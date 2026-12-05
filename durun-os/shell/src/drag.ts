// ドラッグ。掴んでいる間から、離したときと同じ組み替えを画面側の木に当てて描く（印や枠は出さない）。
// 落とす先は辺 4 つと真ん中（VS Code、Dockview、FlexLayout と同じ）。印は DOM の data-drop で付け、elementsFromPoint で拾う。
import type { Rect } from '@durun-os/sdk';
import { type Edge, type FreeProps, holeOf, type LayoutAction, type LayoutDoc, parentOf, reduce, resizeLinked, type Zone, within } from '@durun-os/system';
import { dispatch, isLocked, setPreview, shellState } from './ctx.ts';

const EDGE = 0.28;
const THRESHOLD = 5;
const SNAP_EDGE = 6;
const TITLE_H = 28;
const GRAB_W = 120;
const FRAME_CHROME_W = 6;
const FRAME_CHROME_H = TITLE_H + 3;
const DEFAULT_FLOAT: [number, number] = [520, 380];
const GRAB_MIN_X = 24;

export type Size = { width: number; height: number };

export const setDragging = (on: boolean): void => {
  document.body.dataset.dragging = on ? '1' : '0';
};

/** 見出しがデスクトップの中に残るように寄せる。下や右へ出しすぎると、掴めなくなるため。 */
export const keepGrabbable = (r: Rect, area: Size | undefined): Rect => {
  if (!area) return r;
  return { ...r, x: Math.min(Math.max(0, r.x), Math.max(0, area.width - GRAB_W)), y: Math.min(Math.max(0, r.y), Math.max(0, area.height - TITLE_H)) };
};

/**
 * ポインタを押してから離すまで、動いた量を渡し続ける。
 * 掴んだ要素はドラッグの途中で描き直されて消えることがあるので、ポインタは文書の根に捕まえさせる。
 * ブラウザペインの上で離しても、捕まえているので離したことが届く。
 */
export const drag = (e: PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, done: (dx: number, dy: number, ev: PointerEvent) => void): void => {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = document.documentElement;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let last = { dx: 0, dy: 0, ev: e };
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // 押されていないポインタ（合成のイベント）は捕まえられない。下の buttons の確かめで終える。
  }
  // 押しただけ（クリック）でペインを画像に替えないよう、動き始めてからドラッグ中にする。
  let moved = false;
  let ended = false;
  const finish = (): void => {
    if (ended) return;
    ended = true;
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', finish, true);
    el.removeEventListener('lostpointercapture', finish);
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (moved) setDragging(false);
    done(last.dx, last.dy, last.ev);
  };
  const onMove = (ev: PointerEvent): void => {
    if (ev.buttons === 0) return finish();
    if (!moved) {
      moved = true;
      setDragging(true);
    }
    last = { dx: ev.clientX - x0, dy: ev.clientY - y0, ev };
    move(last.dx, last.dy, ev);
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', finish, true);
  el.addEventListener('lostpointercapture', finish);
};

// ─── 落とす先 ─────────────────────────────────────────────────────────

type Hit = { kind: 'dock'; target: string; zone: Zone } | { kind: 'free'; parent: string; area: DOMRect } | { kind: 'ws'; id: string; el: HTMLElement } | { kind: 'self' };

const zoneOf = (r: DOMRect, x: number, y: number): Zone => {
  const fx = (x - r.left) / r.width;
  const fy = (y - r.top) / r.height;
  const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  const [edge, dist] = Object.entries(d).sort((a, b) => a[1] - b[1])[0] as [Zone, number];
  return dist < EDGE ? edge : 'center';
};

/**
 * ポインタの下で、node を置ける先を探す。描いているのは組み替えた後の木なので、
 * 浮いている自分の枠は透かして下を見る。組み込まれた自分の上なら self（今の組み替えを保つ）。
 */
const hitTest = (x: number, y: number, node: string): Hit | undefined => {
  const view = shellState.view;
  for (const el of document.elementsFromPoint(x, y)) {
    if (el.closest(`[data-frame="${node}"]`)) continue;
    const t = el.closest<HTMLElement>('[data-drop]');
    if (!t) continue;
    const id = t.dataset.node ?? '';
    switch (t.dataset.drop) {
      case 'ws':
        return { kind: 'ws', id: t.dataset.ws ?? '', el: t };
      case 'tabbar':
        return within(view, id, node) ? { kind: 'self' } : { kind: 'dock', target: id, zone: 'center' };
      case 'leaf':
        return id === node || within(view, id, node) ? { kind: 'self' } : { kind: 'dock', target: id, zone: zoneOf(t.getBoundingClientRect(), x, y) };
      case 'free':
        return within(view, id, node) ? { kind: 'self' } : { kind: 'free', parent: id, area: t.getBoundingClientRect() };
      default:
        return undefined;
    }
  }
  return undefined;
};

/** 自由配置の枠を端へ寄せたときの吸い付き（Windows のスナップ）。左右の端で半分、上の端で最大化。 */
const snapOf = (area: DOMRect, x: number, y: number): Rect | 'max' | undefined => {
  const half = area.width / 2;
  if (x - area.left <= SNAP_EDGE) return { x: 0, y: 0, width: half, height: area.height };
  if (area.right - x <= SNAP_EDGE) return { x: half, y: 0, width: half, height: area.height };
  if (y - area.top <= SNAP_EDGE) return 'max';
  return undefined;
};

/** デスクトップのボタンだけは組み替えを描けない（ほかのデスクトップへ移る）ので、ボタンを光らせる。 */
const markWs = (el: HTMLElement | undefined): void => {
  for (const b of document.querySelectorAll('.ws.drop-on')) if (b !== el) b.classList.remove('drop-on');
  el?.classList.add('drop-on');
};

// ─── 掴んで動かす ───────────────────────────────────────────────────────

type Grab = { w: number; h: number; ox: number; oy: number };

/** 浮かせたときの大きさと、ポインタが見出しのどこを掴んでいるか。 */
const grabOf = (base: LayoutDoc, node: string, from: HTMLElement | undefined, x: number, y: number): Grab => {
  const p = parentOf(base, node);
  const frame = document.querySelector<HTMLElement>(`[data-frame="${node}"]`);
  if (p?.layout === 'free' && frame) {
    const r = frame.getBoundingClientRect();
    return { w: r.width, h: r.height, ox: x - r.left, oy: Math.min(y - r.top, TITLE_H - 4) };
  }
  const r = from?.getBoundingClientRect();
  const w = r?.width ? r.width + FRAME_CHROME_W : DEFAULT_FLOAT[0];
  const h = r?.height ? r.height + FRAME_CHROME_H : DEFAULT_FLOAT[1];
  const ox = r ? Math.min(Math.max(x - r.left, GRAB_MIN_X), w - GRAB_W) : GRAB_MIN_X;
  return { w, h, ox, oy: TITLE_H / 2 };
};

let previewId = 0;
const newPreviewId = (): string => `pv${++previewId}`;

/** 離した後、メインから木が届くまで組み替えた木を描き続ける。届いたら Shell が clearPreview で戻す。 */
let dropped = false;
export const onDocArrivedAfterDrop = (): void => {
  if (!dropped) return;
  dropped = false;
  setPreview(undefined);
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

/** 自由配置の枝 parent で、node を除いた見えている枠が整列していて空きが 1 つだけなら、その空き。 */
const holeIn = (doc: LayoutDoc, parent: string, node: string, area: Size): Rect | undefined => {
  const p = doc.nodes[parent];
  if (p?.kind !== 'container' || p.layout !== 'free') return undefined;
  const props = p.props as FreeProps;
  const others = props.order.filter((c) => c !== node && !props.minimized?.includes(c) && props.maximized !== c);
  return holeOf(others.map((c) => props.rects[c] as Rect), area);
};

/** 置き先に合うアクション。枠のまま同じデスクトップで動かすときは move にして、重なり順と最大化を保つ。 */
const actionFor = (base: LayoutDoc, node: string, hit: Hit, g: Grab, x: number, y: number): LayoutAction | undefined => {
  if (hit.kind === 'dock') return { type: 'relocate', node, to: { kind: 'dock', target: hit.target, zone: hit.zone } };
  if (hit.kind !== 'free') return undefined;
  const area = { width: hit.area.width, height: hit.area.height };
  const own = parentOf(base, node)?.id === hit.parent;
  // ほかの枠が整列していて空きが 1 つだけなら、まだ整列中とみなす。空きの上で離すと、その空きにはまる。
  const hole = holeIn(base, hit.parent, node, area);
  const px = x - hit.area.left;
  const py = y - hit.area.top;
  if (hole && px >= hole.x && px <= hole.x + hole.width && py >= hole.y && py <= hole.y + hole.height) {
    // 空きは「空き」の葉があるタイルと同じに扱う。真ん中ならはまり、辺へ寄せたらその側の半分に寄る（残りは空きのまま）。
    const zone = zoneOf(new DOMRect(hit.area.left + hole.x, hit.area.top + hole.y, hole.width, hole.height), x, y);
    const rect = halfOf(hole, zone);
    return own ? { type: 'move', parent: hit.parent, child: node, rect } : { type: 'relocate', node, to: { kind: 'float', parent: hit.parent, rect } };
  }
  if (own) {
    const snap = snapOf(hit.area, x, y);
    if (snap === 'max') return { type: 'maximize', parent: hit.parent, child: node, on: true };
    if (snap) return { type: 'move', parent: hit.parent, child: node, rect: snap };
  }
  const rect = keepGrabbable({ x: x - hit.area.left - g.ox, y: y - hit.area.top - g.oy, width: g.w, height: g.h }, area);
  return own ? { type: 'move', parent: hit.parent, child: node, rect } : { type: 'relocate', node, to: { kind: 'float', parent: hit.parent, rect } };
};

/**
 * 真ん中に置いてタブにまとめた後、ポインタはまとめたタブの上（自分の上）にいる。
 * そのタブの箱は元の葉の場所そのものなので、箱の中で端へ寄ったら、元の葉のその辺へ置き直す。
 */
const escapeTabs = (action: LayoutAction | undefined, x: number, y: number): LayoutAction | undefined => {
  if (action?.type !== 'relocate' || action.to.kind !== 'dock' || action.to.zone !== 'center') return undefined;
  const box = document.querySelector<HTMLElement>(`.tabs .tab-body [data-node="${action.node}"]`)?.closest<HTMLElement>('.tabs');
  if (!box) return undefined;
  const zone = zoneOf(box.getBoundingClientRect(), x, y);
  return zone === 'center' ? undefined : { ...action, to: { ...action.to, zone } };
};

/** 自由配置の枠の縁を掴んで大きさを変える。辺を共有する枠は、タイルの仕切りと同じく一緒に動く。 */
export const dragResize = (e: PointerEvent, parent: string, id: string, edge: Edge): void => {
  if (isLocked()) return;
  let rects: Record<string, Rect> | undefined;
  let last: Record<string, Rect> | undefined;
  // 掴んだ位置（デスクトップの座標）。同じ側に並ぶ隣の枠と一緒に動かすかを、境目からの距離で決める。
  const area = document.querySelector<HTMLElement>(`[data-drop="free"][data-node="${parent}"]`)?.getBoundingClientRect();
  const grab = area ? { x: e.clientX - area.left, y: e.clientY - area.top } : undefined;
  drag(
    e,
    (dx, dy) => {
      const base = shellState.doc;
      const p = base.nodes[parent];
      if (p?.kind !== 'container' || p.layout !== 'free') return;
      const props = p.props as FreeProps;
      // 見えている枠だけで仕切りを探す。最小化した枠は動かさない。
      rects ??= Object.fromEntries(props.order.filter((c) => !props.minimized?.includes(c)).map((c) => [c, props.rects[c] as Rect]));
      last = resizeLinked(rects, id, edge, dx, dy, grab);
      setPreview(reduce(base, { type: 'rects', parent, rects: last }, newPreviewId));
    },
    () => {
      if (!last) return setPreview(undefined);
      dropped = true;
      dispatch({ type: 'rects', parent, rects: last });
    },
  );
};

/**
 * 枠の見出し、葉の見出し、タブを掴んで動かす。掴んでいる間から、置いたときの配置そのものを描く。
 * 少し動くまではクリックとして扱う。from は、浮かせたときの大きさを取る箱。
 */
export const dragLive = (e: PointerEvent, node: string, onClick?: () => void, from?: HTMLElement): void => {
  if (e.button !== 0) return;
  if (isLocked()) {
    onClick?.();
    return;
  }
  let base: LayoutDoc | undefined;
  let grab: Grab | undefined;
  let action: LayoutAction | undefined;
  let ws: string | undefined;
  drag(
    e,
    (dx, dy, ev) => {
      if (!base && Math.hypot(dx, dy) < THRESHOLD) return;
      // ドラッグの間に届いた木（手前に出したなど）にも当てるよう、毎回いちばん新しい木から組み替える。
      base = shellState.doc;
      grab ??= grabOf(base, node, from, ev.clientX, ev.clientY);
      const hit = hitTest(ev.clientX, ev.clientY, node);
      ws = hit?.kind === 'ws' ? hit.id : undefined;
      markWs(hit?.kind === 'ws' ? hit.el : undefined);
      // 自分の上や、置けない所では今の組み替えを保つ。ただし真ん中でタブに入った後は、端へ寄ったらすぐ分け方を替える。
      if (hit?.kind === 'self') action = escapeTabs(action, ev.clientX, ev.clientY) ?? action;
      else if (hit && hit.kind !== 'ws') action = actionFor(base, node, hit, grab, ev.clientX, ev.clientY);
      setPreview(action && !ws ? reduce(base, action, newPreviewId) : base);
    },
    () => {
      markWs(undefined);
      if (!base) return onClick?.();
      const final: LayoutAction | undefined = ws ? { type: 'ws/send', node, id: ws } : action;
      if (!final) return setPreview(undefined);
      dropped = true;
      dispatch(final);
    },
  );
};

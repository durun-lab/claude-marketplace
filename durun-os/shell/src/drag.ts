// ドラッグ。掴んでいる間から、離したときと同じ組み替えを画面側の木に当てて描く（印や枠は出さない）。
// どこへ置くかは regions.ts が、掴んでいる窓が無いとしたときの配置で決める。
import type { Rect } from '@durun-os/sdk';
import { type Edge, type FreeProps, type LayoutAction, type LayoutDoc, parentOf, reduce, resizeLinked } from '@durun-os/system';
import { dispatch, isLocked, setPreview, shellState } from './ctx.ts';
import { actionFor, type Dest, type Grab, regionAt, regionShapes, type Shape, type Snapshot, takeSnapshot } from './regions.ts';

const THRESHOLD = 5;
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

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEST_LABEL: Record<Dest, string> = { window: '別の窓', pane: 'ペイン', tabs: 'タブ' };

/**
 * マウスが乗っている四角を、行き先の種類ごとに塗り分ける。乗っている領域は濃く塗り、行き先の名前を添える。
 * 形はピラミッドの帯の台形など、四角とは限らないので SVG で描く。
 */
const showShapes = (shapes: Shape[]): void => {
  let svg = document.querySelector<SVGSVGElement>('svg.drop-region');
  if (!svg) {
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.classList.add('drop-region');
    document.body.append(svg);
  }
  svg.style.display = shapes.length ? '' : 'none';
  const kids: SVGElement[] = shapes.map((s) => {
    const p = document.createElementNS(SVG_NS, 'polygon');
    p.setAttribute('points', s.pts.map((pt) => pt.join(',')).join(' '));
    p.setAttribute('class', `dest-${s.dest}${s.active ? ' active' : ''}`);
    return p;
  });
  const on = shapes.find((s) => s.active);
  if (on) {
    const t = document.createElementNS(SVG_NS, 'text');
    t.setAttribute('x', String(on.pts.reduce((a, p) => a + p[0], 0) / on.pts.length));
    t.setAttribute('y', String(on.pts.reduce((a, p) => a + p[1], 0) / on.pts.length));
    t.setAttribute('class', `label dest-${on.dest}`);
    t.textContent = DEST_LABEL[on.dest];
    kids.push(t);
  }
  svg.replaceChildren(...kids);
};

/** デスクトップのボタンだけは組み替えを描けない（ほかのデスクトップへ移る）ので、ボタンを光らせる。 */
const markWs = (el: HTMLElement | undefined): void => {
  for (const b of document.querySelectorAll('.ws.drop-on')) if (b !== el) b.classList.remove('drop-on');
  el?.classList.add('drop-on');
};

// ─── 掴んで動かす ───────────────────────────────────────────────────────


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
  let snap: Snapshot | undefined;
  drag(
    e,
    (dx, dy, ev) => {
      if (!base && Math.hypot(dx, dy) < THRESHOLD) return;
      // ドラッグの間に届いた木（手前に出したなど）にも当てるよう、毎回いちばん新しい木から組み替える。
      base = shellState.doc;
      grab ??= grabOf(base, node, from, ev.clientX, ev.clientY);
      // 葉とタブの列の位置は、組み替える前（掴んだ瞬間）の画面から取っておく。
      snap ??= takeSnapshot(base, node);
      if (!snap) return;
      const region = regionAt(base, snap, node, ev.clientX, ev.clientY);
      ws = region?.kind === 'ws' ? region.id : undefined;
      markWs(region?.kind === 'ws' ? region.el : undefined);
      if (region && region.kind !== 'ws') action = actionFor(base, snap, node, region, grab, ev.clientX, ev.clientY);
      showShapes(region && region.kind !== 'ws' ? regionShapes(region, snap) : []);
      setPreview(action && !ws ? reduce(base, action, newPreviewId) : base);
    },
    () => {
      markWs(undefined);
      showShapes([]);
      if (!base) return onClick?.();
      const final: LayoutAction | undefined = ws ? { type: 'ws/send', node, id: ws } : action;
      if (!final) return setPreview(undefined);
      dropped = true;
      dispatch(final);
    },
  );
};

// ドラッグ。掴んでいる間から、離したときと同じ組み替えを画面側の木に当てて描く（印や枠は出さない）。
// どこへ置くかは regions.ts が、掴んでいる窓が無いとしたときの配置で決める。
// 窓がこの画面の外へ大きくはみ出したら、その場で OS の窓として切り離し、離すまでポインタに付いて動かす（Chrome のタブを引き抜くのと同じ）。
import type { Rect } from '@durun-os/sdk';
import { type ClickMark, DRAG_THRESHOLD, type Edge, type FreeProps, isDoubleClick, type LayoutAction, type LayoutDoc, moveModeOf, type OuterDrag, parentOf, reduce, resizeLinked, setting, type Zone } from '@durun-os/system';
import { dispatch, rootOf, setPreview, shellState } from './ctx.ts';
import { type MenuItem, openMenu } from './Menu.tsx';
import { actionFor, type Dest, type Grab, regionAt, regionShapes, type Shape, type Snapshot, takeSnapshot, tileShapes } from './regions.ts';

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
 * ポインタを押してから離すまで、動いた量を渡し続ける。button は掴むボタン（0 が左、2 が右）。右のときは、離した後に OS が出す右クリックのメニューを止める（短いクリックのメニューは呼び手が出す）。
 * 掴んだ要素はドラッグの途中で描き直されて消えることがあるので、ポインタは文書の根に捕まえさせる。
 * ブラウザペインの上で離しても、捕まえているので離したことが届く。
 */
export const drag = (e: PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, done: (dx: number, dy: number, ev: PointerEvent) => void, button = 0): void => {
  if (e.button !== button) return;
  e.preventDefault();
  const el = document.documentElement;
  const x0 = e.clientX;
  const y0 = e.clientY;
  const swallow = (ev: Event): void => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  if (button === 2) window.addEventListener('contextmenu', swallow, true);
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
    // contextmenu は Windows では離した後に届くので、少し待ってから外す。
    if (button === 2) setTimeout(() => window.removeEventListener('contextmenu', swallow, true), CONTEXT_MENU_WAIT_MS);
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

/** 右ボタンを離してから OS の contextmenu が届くまでの待ち。 */
const CONTEXT_MENU_WAIT_MS = 200;

/** 動かさずに離した左クリックが、ダブルクリックの 2 回目なら真。 */
let lastClick: ClickMark | undefined;
const doubleClicked = (key: string, ev: PointerEvent): boolean => {
  const cur: ClickMark = { key, time: ev.timeStamp, x: ev.clientX, y: ev.clientY };
  const hit = isDoubleClick(lastClick, cur);
  lastClick = hit ? undefined : cur;
  return hit;
};

const swapped = (): boolean => setting('mouse.primaryButton') === 'right';

/** 見出しの短いクリックの扱い。menu は右の短いクリックで出す項目、onDouble は左のダブルクリック。 */
export type TitleClicks = { menu?: () => MenuItem[]; onDouble?: () => void };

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

/** 外の窓がこの窓の上へドラッグされてきた。この窓（1 組のタイル）のどこに入るかを塗る。ペインは画像に替えて、塗りを上に出す。 */
export const showTileHint = (zone: Zone | undefined): void => {
  setDragging(!!zone);
  showShapes(zone ? tileShapes({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, zone) : []);
};

/** 掴んだ窓（大きさと掴んだ位置は g）が、この画面の外へはみ出している割合。 */
const outsideRatio = (g: Grab, ev: PointerEvent): number => {
  const x = ev.clientX - g.ox;
  const y = ev.clientY - g.oy;
  const w = Math.max(0, Math.min(x + g.w, window.innerWidth) - Math.max(x, 0));
  const h = Math.max(0, Math.min(y + g.h, window.innerHeight) - Math.max(y, 0));
  return 1 - (w * h) / (g.w * g.h);
};
const pointerOut = (ev: PointerEvent): boolean => ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= window.innerWidth || ev.clientY >= window.innerHeight;
/** ポインタが画面の外にあり、窓が設定の割合よりはみ出したら切り離す。戻すのは、ポインタが画面に戻り、はみ出しが次の割合を割ったとき。 */
const tearOffRatio = (): number => Number(setting('windows.tearOffThreshold')) / 100;
const TEAR_BACK = 0.3;
const newWinId = (): string => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** 外へ出した窓の見出しを掴んで、OS の窓そのものを動かす。整列のボタンなら、ほかの外の窓の上で離すとその窓のペインかタブになり、ホストの窓の上で離すとホストへ戻る。 */
export const dragOuter = (e: PointerEvent, id: string, clicks: TitleClicks = {}): void => {
  const mode = moveModeOf(e.button, swapped());
  if (!mode) return;
  const plain = mode === 'plain';
  const ox = e.clientX;
  const oy = e.clientY;
  let moved = false;
  drag(
    e,
    (dx, dy, ev) => {
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      window.shell.win.drag(id, ev.screenX, ev.screenY, ox, oy, plain);
    },
    (_dx, _dy, ev) => {
      if (moved) return window.shell.win.drop(id, ev.screenX, ev.screenY, ox, oy, plain);
      if (e.button === 2) return clicks.menu && openMenu(e.clientX, e.clientY, clicks.menu());
      if (clicks.onDouble && doubleClicked(id, e)) clicks.onDouble();
    },
    e.button,
  );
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

/** ポインタの下の行き先を決め、塗り分けと、離したときと同じ配置を描く。ホストの中のドラッグと、外の窓を戻すドラッグで共有する。 */
const liveStep = (base: LayoutDoc, snap: Snapshot, node: string, grab: Grab, x: number, y: number, prev: LayoutAction | undefined): { action: LayoutAction | undefined; ws: string | undefined } => {
  const region = regionAt(base, snap, node, x, y);
  const ws = region?.kind === 'ws' ? region.id : undefined;
  markWs(region?.kind === 'ws' ? region.el : undefined);
  const action = region && region.kind !== 'ws' ? actionFor(base, snap, node, region, grab, x, y) : prev;
  showShapes(region && region.kind !== 'ws' ? regionShapes(region, snap) : []);
  setPreview(action && !ws ? reduce(base, action, newPreviewId) : base);
  return { action, ws };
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
export const dragLive = (e: PointerEvent, node: string, onClick?: () => void, from?: HTMLElement, clicks: TitleClicks = {}): void => {
  const mode = moveModeOf(e.button, swapped());
  if (!mode) return;
  let base: LayoutDoc | undefined;
  let grab: Grab | undefined;
  let action: LayoutAction | undefined;
  let ws: string | undefined;
  let snap: Snapshot | undefined;
  /** 切り離して OS の窓にしたら、その窓の id。 */
  let torn: string | undefined;
  /** 切り離すか戻すかを決める。決めたら true を返し、この動きでは組み替えを描かない。 */
  const tearOff = (b: LayoutDoc, g: Grab, ev: PointerEvent): boolean => {
    const out = outsideRatio(g, ev);
    if (torn) {
      if (pointerOut(ev) || out >= TEAR_BACK) {
        window.shell.win.drag(torn, ev.screenX, ev.screenY, g.ox, g.oy, mode === 'plain');
        return true;
      }
      // 画面へ戻ってきたら、この画面の窓に戻し、続けて組み替えを描く。
      torn = undefined;
      const root = rootOf(b);
      if (root) dispatch({ type: 'relocate', node, to: { kind: 'float', parent: root, rect: { x: ev.clientX - g.ox, y: ev.clientY - g.oy, width: g.w, height: g.h } } });
      return false;
    }
    if (!pointerOut(ev) || out < tearOffRatio()) return false;
    torn = newWinId();
    const open: LayoutAction = { type: 'outer/open', node, id: torn, bounds: { x: Math.round(ev.screenX - g.ox), y: Math.round(ev.screenY - g.oy), width: Math.round(g.w), height: Math.round(g.h) } };
    action = undefined;
    ws = undefined;
    markWs(undefined);
    showShapes([]);
    setPreview(reduce(b, open, newPreviewId));
    dispatch(open);
    return true;
  };
  drag(
    e,
    (dx, dy, ev) => {
      if (!base && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      // ドラッグの間に届いた木（手前に出したなど）にも当てるよう、毎回いちばん新しい木から組み替える。
      base = shellState.doc;
      grab ??= grabOf(base, node, from, ev.clientX, ev.clientY);
      if (tearOff(base, grab, ev)) return;
      // 葉とタブの列の位置は、組み替える前（掴んだ瞬間）の画面から取っておく。
      snap ??= takeSnapshot(base, node);
      if (!snap) return;
      if (mode === 'plain') {
        // そのまま動かす。ポインタの下の窓や端を見ず、掴んだ位置のまま置く。
        ws = undefined;
        action = actionFor(base, snap, node, { kind: 'desk' }, grab, ev.clientX, ev.clientY);
        return setPreview(action ? reduce(base, action, newPreviewId) : base);
      }
      ({ action, ws } = liveStep(base, snap, node, grab, ev.clientX, ev.clientY, action));
    },
    (_dx, _dy, ev) => {
      markWs(undefined);
      showShapes([]);
      if (!base) {
        if (e.button === 2) return clicks.menu && openMenu(e.clientX, e.clientY, clicks.menu());
        if (clicks.onDouble && doubleClicked(node, e)) return clicks.onDouble();
        return onClick?.();
      }
      if (torn) {
        // 離した後も、木が届くまでは切り離した後の木を描き続ける。
        dropped = true;
        return window.shell.win.drop(torn, ev.screenX, ev.screenY, grab?.ox ?? 0, grab?.oy ?? 0, mode === 'plain');
      }
      const final: LayoutAction | undefined = ws ? { type: 'ws/send', node, id: ws } : action;
      if (!final) return setPreview(undefined);
      dropped = true;
      dispatch(final);
    },
    e.button,
  );
};

/** 外の窓をホストの窓の上へ持ってきている間の、行き先の判定。 */
let fromOuter: { id: string; snap?: Snapshot; action?: LayoutAction; ws?: string } | undefined;

/**
 * 外の窓の見出しがホストの窓の上を動いている（メインが位置を中継する）。ホストの中で掴んだときと同じ 9 領域で行き先を決めて描き、離したら入れる。
 * 外の窓の中身（ペインやタブを含む 1 組のタイル）をまとめて 1 つの窓として扱う。
 */
export const onOuterDrag = (d: OuterDrag | undefined): void => {
  if (!d) {
    if (!fromOuter) return;
    fromOuter = undefined;
    markWs(undefined);
    showShapes([]);
    setDragging(false);
    setPreview(undefined);
    return;
  }
  const base = shellState.doc;
  if (fromOuter?.id !== d.id) fromOuter = { id: d.id };
  setDragging(true);
  fromOuter.snap ??= takeSnapshot(base, d.node);
  const grab: Grab = { w: d.w, h: d.h, ox: d.ox, oy: d.oy };
  if (fromOuter.snap) Object.assign(fromOuter, liveStep(base, fromOuter.snap, d.node, grab, d.x, d.y, fromOuter.action));
  if (!d.drop) return;
  const { ws, action } = fromOuter;
  fromOuter = undefined;
  markWs(undefined);
  showShapes([]);
  setDragging(false);
  dropped = true;
  // 行き先が決まらなかったときも、外の窓の今の位置でホストへ戻す。
  dispatch(ws ? { type: 'ws/send', node: d.node, id: ws } : (action ?? { type: 'outer/rejoin', id: d.id }));
};

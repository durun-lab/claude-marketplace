// ドラッグと、落とす先の見つけ方。落とす先は辺 4 つと真ん中（VS Code、Dockview、FlexLayout と同じ）。
// 落とす先の印は DOM の data-drop で付け、ポインタの下の要素を elementsFromPoint で拾う。並べ方の種類によらず同じ判定で済む。
import type { Rect } from '@durun-os/sdk';
import { appOf, type LayoutAction, type Zone, within } from '@durun-os/system';
import { dispatch, isLocked, shellState } from './ctx.ts';

const EDGE = 0.28;
const THRESHOLD = 5;
const SNAP_EDGE = 6;
const FLOAT_W = 520;
const FLOAT_H = 380;
const GHOST_OFFSET = 14;

export const setDragging = (on: boolean): void => {
  document.body.dataset.dragging = on ? '1' : '0';
};

/**
 * ポインタを押してから離すまで、動いた量を渡し続ける。
 * ブラウザペインの上で離すと、離したことがシェルに届かないので、押した要素にポインタを捕まえさせる。
 * 捕まえ損ねても、ボタンが離れた状態の移動か、捕まえが外れたことで終える。
 */
export const drag = (e: PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, done: (dx: number, dy: number, ev: PointerEvent) => void): void => {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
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
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', finish);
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
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', finish);
  el.addEventListener('lostpointercapture', finish);
};

// ─── 落とす先 ─────────────────────────────────────────────────────────

export type Drop =
  | { kind: 'dock'; target: string; zone: Zone; preview: DOMRect }
  | { kind: 'float'; parent: string; rect: Rect; preview: DOMRect }
  | { kind: 'ws'; id: string; preview: DOMRect }
  | { kind: 'snap'; rect: Rect | 'max'; preview: DOMRect };

const zoneOf = (r: DOMRect, x: number, y: number): Zone => {
  const fx = (x - r.left) / r.width;
  const fy = (y - r.top) / r.height;
  const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  const [edge, dist] = Object.entries(d).sort((a, b) => a[1] - b[1])[0] as [Zone, number];
  return dist < EDGE ? edge : 'center';
};

const previewOf = (r: DOMRect, zone: Zone): DOMRect => {
  const half = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5], center: [0, 0, 1, 1] }[zone];
  const [fx, fy, fw, fh] = half as [number, number, number, number];
  return new DOMRect(r.left + r.width * fx, r.top + r.height * fy, r.width * fw, r.height * fh);
};

type HitOpts = { node: string; exclude?: HTMLElement; floatSize?: [number, number]; ownFree?: string };

/** ポインタの下で、node を落とせる先を探す。自分の中には落とせない。 */
export const hitTest = (x: number, y: number, o: HitOpts): Drop | undefined => {
  const doc = shellState.doc;
  for (const el of document.elementsFromPoint(x, y)) {
    if (o.exclude?.contains(el)) continue;
    const t = (el as HTMLElement).closest<HTMLElement>('[data-drop]');
    if (!t || o.exclude?.contains(t)) continue;
    const id = t.dataset.node ?? '';
    const r = t.getBoundingClientRect();
    switch (t.dataset.drop) {
      case 'ws':
        return { kind: 'ws', id: t.dataset.ws ?? '', preview: r };
      case 'tabbar':
        if (within(doc, id, o.node)) return undefined;
        return { kind: 'dock', target: id, zone: 'center', preview: (t.parentElement ?? t).getBoundingClientRect() };
      case 'leaf': {
        if (id === o.node || within(doc, id, o.node)) return undefined;
        const zone = zoneOf(r, x, y);
        return { kind: 'dock', target: id, zone, preview: previewOf(r, zone) };
      }
      case 'free': {
        if (o.ownFree === id) return undefined;
        const [w, h] = o.floatSize ?? [FLOAT_W, FLOAT_H];
        const rect = { x: x - r.left - GHOST_OFFSET, y: y - r.top - GHOST_OFFSET, width: w, height: h };
        return { kind: 'float', parent: id, rect, preview: new DOMRect(x - GHOST_OFFSET, y - GHOST_OFFSET, w, h) };
      }
      default:
        return undefined;
    }
  }
  return undefined;
};

/** 自由配置の枠を端へ寄せたときの吸い付き（Windows のスナップ）。左右の端で半分、上の端で最大化。 */
export const snapOf = (area: DOMRect, x: number, y: number): Drop | undefined => {
  const half = area.width / 2;
  if (x - area.left <= SNAP_EDGE) return { kind: 'snap', rect: { x: 0, y: 0, width: half, height: area.height }, preview: new DOMRect(area.left, area.top, half, area.height) };
  if (area.right - x <= SNAP_EDGE) return { kind: 'snap', rect: { x: half, y: 0, width: half, height: area.height }, preview: new DOMRect(area.left + half, area.top, half, area.height) };
  if (y - area.top <= SNAP_EDGE) return { kind: 'snap', rect: 'max', preview: area };
  return undefined;
};

// ─── 印（落とす先の影と、ポインタに付く札） ─────────────────────────────

const overlay = (cls: string): HTMLElement => {
  let el = document.querySelector<HTMLElement>(`.${cls}`);
  if (!el) {
    el = Object.assign(document.createElement('div'), { className: cls });
    document.body.append(el);
  }
  return el;
};

export const showPreview = (d: Drop | undefined): void => {
  const el = overlay('dock-preview');
  if (!d) {
    el.hidden = true;
    return;
  }
  const r = d.preview;
  Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  el.dataset.kind = d.kind;
  el.hidden = false;
};

const showGhost = (label: string | undefined, x = 0, y = 0): void => {
  const el = overlay('drag-ghost');
  if (!label) {
    el.hidden = true;
    return;
  }
  el.textContent = label;
  Object.assign(el.style, { left: `${x + GHOST_OFFSET}px`, top: `${y + GHOST_OFFSET}px` });
  el.hidden = false;
};

/** 落とす先に合うアクション。 */
export const actionFor = (node: string, d: Drop): LayoutAction | undefined => {
  if (d.kind === 'dock') return { type: 'relocate', node, to: { kind: 'dock', target: d.target, zone: d.zone } };
  if (d.kind === 'float') return { type: 'relocate', node, to: { kind: 'float', parent: d.parent, rect: d.rect } };
  if (d.kind === 'ws') return { type: 'ws/send', node, id: d.id };
  return undefined;
};

/**
 * 葉の見出しやタブを掴んで、別の場所へ動かす。少し動くまではクリックとして扱う。
 * 落とす先が無いところで離したら何もしない。
 */
export const dragNode = (e: PointerEvent, node: string, label: string, onClick?: () => void): void => {
  if (e.button !== 0) return;
  if (isLocked()) {
    onClick?.();
    return;
  }
  const n = shellState.doc.nodes[node];
  const size = n?.kind === 'leaf' ? appOf(n.app)?.manifest.defaultSize : undefined;
  let started = false;
  let target: Drop | undefined;
  drag(
    e,
    (dx, dy, ev) => {
      if (!started && Math.hypot(dx, dy) < THRESHOLD) return;
      started = true;
      target = hitTest(ev.clientX, ev.clientY, { node, floatSize: size ? [size[0], size[1]] : undefined });
      showPreview(target);
      showGhost(label, ev.clientX, ev.clientY);
    },
    () => {
      showPreview(undefined);
      showGhost(undefined);
      if (!started) return onClick?.();
      const a = target && actionFor(node, target);
      if (a) dispatch(a);
    },
  );
};

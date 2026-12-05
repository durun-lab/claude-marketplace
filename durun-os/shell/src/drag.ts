// ドラッグと、落とす先の見つけ方。落とす先は辺 4 つと真ん中（VS Code、Dockview、FlexLayout と同じ）。
// 落とす先の印は DOM の data-drop で付け、ポインタの下の要素を elementsFromPoint で拾う。並べ方の種類によらず同じ判定で済む。
import type { Rect } from '@durun-os/sdk';
import { type LayoutAction, liftLeaf, settleLeaves, type Zone, within } from '@durun-os/system';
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

// ─── 落とす先の影 ─────────────────────────────────────────────────────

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

/** 落とす先に合うアクション。 */
export const actionFor = (node: string, d: Drop): LayoutAction | undefined => {
  if (d.kind === 'dock') return { type: 'relocate', node, to: { kind: 'dock', target: d.target, zone: d.zone } };
  if (d.kind === 'float') return { type: 'relocate', node, to: { kind: 'float', parent: d.parent, rect: d.rect } };
  if (d.kind === 'ws') return { type: 'ws/send', node, id: d.id };
  return undefined;
};

// ─── 持ち運ぶ窓 ─────────────────────────────────────────────────────────
// 葉をドラッグしている間は、札や枠の代わりに中身そのものを青い見出し付きの窓に入れてポインタに付ける。
// 中身は置き場の要素を移すだけなので、iframe も読み直さない。木が描き直されたら元か新しい場所へ戻す。

const CARRY_TITLE_H = 22;
const FRAME_TITLE_H = 28;
const FRAME_BORDER = 3;
const CARRY_DEFAULT: [number, number] = [360, 260];

const carryWindow = (): { win: HTMLElement; title: HTMLElement; body: HTMLElement } => {
  const win = overlay('carry-window');
  if (!win.firstChild) {
    win.append(Object.assign(document.createElement('div'), { className: 'carry-title' }), Object.assign(document.createElement('div'), { className: 'carry-body' }));
  }
  return { win, title: win.firstChild as HTMLElement, body: win.lastChild as HTMLElement };
};

/** 持ち運びの段階。ドラッグの間に届いた木（手前に出したなど）では戻さず、離した後に届いた木で戻す。 */
let carryPhase: 'idle' | 'carrying' | 'dropped' = 'idle';

/** 木が届いて描き終えたら呼ぶ。離した後なら、持ち運んでいた中身を新しい場所へ入れる。 */
export const afterRender = (): void => {
  if (carryPhase === 'dropped') endCarry();
};

const endCarry = (): void => {
  carryPhase = 'idle';
  settleLeaves();
  const { win, body } = carryWindow();
  win.hidden = true;
  // 中身（葉）は戻した後なので、残っているのは空きの札だけ。
  body.replaceChildren();
};

const startCarry = (node: string, label: string, from: HTMLElement | undefined, x: number, y: number): { w: number; h: number; ox: number; oy: number } => {
  const { win, title, body } = carryWindow();
  carryPhase = 'carrying';
  const r = from?.getBoundingClientRect();
  const w = r?.width || CARRY_DEFAULT[0];
  const h = r?.height || CARRY_DEFAULT[1];
  title.textContent = label;
  body.replaceChildren();
  if (!liftLeaf(node, body)) body.append(Object.assign(document.createElement('div'), { className: 'carry-note', textContent: label }));
  Object.assign(win.style, { width: `${w}px`, height: `${h}px` });
  win.hidden = false;
  // 掴んだ位置がポインタの下に残るようにずらす。元の箱の外で掴んだ（タブ）ときは見出しの左上を掴んだことにする。
  const inside = r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  return { w, h, ox: inside ? x - r.left : GHOST_OFFSET, oy: inside ? y - r.top : CARRY_TITLE_H / 2 };
};

const moveCarry = (x: number, y: number): DOMRect => {
  const { win } = carryWindow();
  win.style.left = `${x}px`;
  win.style.top = `${y}px`;
  return win.getBoundingClientRect();
};

/**
 * 葉の見出しやタブを掴んで、別の場所へ動かす。少し動くまではクリックとして扱う。
 * from は持ち運ぶ窓の大きさを取る箱。落とす先が無いところで離したら元へ戻す。
 */
export const dragNode = (e: PointerEvent, node: string, label: string, onClick?: () => void, from?: HTMLElement): void => {
  if (e.button !== 0) return;
  if (isLocked()) {
    onClick?.();
    return;
  }
  let carry: ReturnType<typeof startCarry> | undefined;
  let target: Drop | undefined;
  drag(
    e,
    (dx, dy, ev) => {
      if (!carry && Math.hypot(dx, dy) < THRESHOLD) return;
      carry ??= startCarry(node, label, from, ev.clientX, ev.clientY);
      const box = moveCarry(ev.clientX - carry.ox, ev.clientY - carry.oy);
      target = hitTest(ev.clientX, ev.clientY, { node });
      // 浮かせる先は、持ち運んでいる窓の位置と大きさそのまま。窓が見えているので影は出さない。
      if (target?.kind === 'float') {
        const area = document.querySelector<HTMLElement>(`[data-drop="free"][data-node="${target.parent}"]`)?.getBoundingClientRect();
        if (area) target.rect = { x: box.left - area.left, y: box.top - area.top - (FRAME_TITLE_H - CARRY_TITLE_H), width: box.width + FRAME_BORDER * 2, height: box.height + FRAME_TITLE_H - CARRY_TITLE_H + FRAME_BORDER };
      }
      showPreview(target?.kind === 'float' ? undefined : target);
    },
    () => {
      showPreview(undefined);
      if (!carry) return onClick?.();
      const a = target && actionFor(node, target);
      if (!a) return endCarry();
      // 木が届いて描き直されたら、Shell が afterRender で新しい場所へ入れる。
      carryPhase = 'dropped';
      dispatch(a);
    },
  );
};

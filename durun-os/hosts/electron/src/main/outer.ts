// ホストの窓の外へ出した窓。木の outer に合わせて OS の窓を開け閉めし、見出しのドラッグで画面の上を動かす。
// ほかの外の窓の上で離したら、その窓の 1 組のタイルにペインかタブとして入れる。
// ホストの窓の上では、位置をホストの画面へ中継し、ホストの中でのドラッグと同じ判定で行き先を決めて入れてもらう。
import type { BrowserWindow, WebContents } from 'electron';
import type { Rect } from '@durun-os/sdk';
import { paneZoneAt } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc, OuterDrag, OuterWindow, Zone } from '@durun-os/system/types';

type Options = {
  doc: () => LayoutDoc;
  apply: (a: LayoutAction) => void;
  /** 外の窓の OS の窓を作る。シェルを読み込み、見出しの無い窓にする。 */
  create: (o: OuterWindow) => BrowserWindow;
  /** ホストの窓。外の窓をこの上で離すと、ホストへ戻す。 */
  host: () => BrowserWindow | null;
  /** 閉じる窓に載っているペインを逃がす。 */
  release: (w: BrowserWindow) => void;
};

/** ホストの組み替えを見せる間、掴んでいる窓は消しておく（Chrome がタブの列へ戻すときと同じ）。0 にせず、ポインタを受け続けさせる。 */
const HIDDEN_OPACITY = 0.01;

const inside = (b: Rect, x: number, y: number): boolean => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;

export const createOuters = (opts: Options) => {
  const wins = new Map<string, BrowserWindow>();
  /** 木から消したので閉じる窓と、アプリを終えるので閉じる窓。閉じたことを木へ返さない。 */
  const closing = new Set<string>();
  let quitting = false;
  let hinted: string | undefined;
  /** 見出しのドラッグの間、窓の大きさを掴んだときの値に留める。 */
  const dragSizes = new Map<string, { width: number; height: number }>();

  const open = (o: OuterWindow): void => {
    const w = opts.create(o);
    wins.set(o.id, w);
    const save = (): void => {
      if (!w.isDestroyed() && !w.isMaximized() && !w.isMinimized()) opts.apply({ type: 'outer/bounds', id: o.id, bounds: w.getBounds() });
    };
    // moved と resized は、人間が OS の操作で動かし終えたときに 1 回だけ来る。見出しのドラッグの間の setBounds では来ない。
    w.on('moved', save);
    w.on('resized', save);
    w.on('close', () => opts.release(w));
    w.on('closed', () => {
      wins.delete(o.id);
      // Alt+F4 などで OS から閉じたら、見出しの × と同じく中身ごと閉じる。
      if (!closing.delete(o.id) && !quitting) opts.apply({ type: 'outer/close', id: o.id });
    });
  };

  const hint = (id: string | undefined, zone?: Zone): void => {
    if (hinted && hinted !== id) wins.get(hinted)?.webContents.send('drop:hint', undefined);
    hinted = id;
    if (id) wins.get(id)?.webContents.send('drop:hint', zone);
  };

  /** ポインタ（画面の座標）の下にある、self 以外の外の窓と、入る辺。 */
  const targetAt = (self: string, x: number, y: number): { id: string; zone: Zone } | undefined => {
    for (const [id, w] of wins) {
      if (id === self || w.isDestroyed() || w.isMinimized() || !w.isVisible()) continue;
      const b = w.getContentBounds();
      if (inside(b, x, y)) return { id, zone: paneZoneAt(b, x, y) };
    }
    return undefined;
  };

  /** 外の窓の根が最大化して持つ、ただ 1 つの中の窓。 */
  /** ポインタ（画面の座標）がホストの窓の中なら、ホストの画面の座標。 */
  const hostAt = (x: number, y: number): { w: BrowserWindow; x: number; y: number } | undefined => {
    const w = opts.host();
    if (!w || w.isDestroyed() || w.isMinimized() || !w.isVisible()) return undefined;
    const b = w.getContentBounds();
    return inside(b, x, y) ? { w, x: x - b.x, y: y - b.y } : undefined;
  };
  /** いまホストの画面へ中継している外の窓。 */
  let overHost: string | undefined;
  const leaveHost = (): void => {
    if (!overHost) return;
    const w = wins.get(overHost);
    if (w && !w.isDestroyed()) w.setOpacity(1);
    const h = opts.host();
    if (h && !h.isDestroyed()) h.webContents.send('outer:drag', undefined);
    overHost = undefined;
  };
  /** ホストの画面へ位置を送る。ホストの中で掴んだ窓から始まったドラッグ（引き抜いた直後）は、ホストの画面が自分で判定するので送らない。 */
  const relayToHost = (id: string, x: number, y: number, ox: number, oy: number, drop: boolean): boolean => {
    const at = hostAt(x, y);
    const node = tileOf(id);
    const w = wins.get(id);
    if (!at || !node || !w || w.isDestroyed()) return false;
    const b = w.getContentBounds();
    const d: OuterDrag = { id, node, x: at.x, y: at.y, w: b.width, h: b.height, ox, oy, drop };
    overHost = id;
    w.setOpacity(HIDDEN_OPACITY);
    at.w.webContents.send('outer:drag', d);
    if (drop) overHost = undefined;
    return true;
  };

  const tileOf = (id: string): string | undefined => {
    const d = opts.doc();
    const root = d.nodes[d.outer?.find((o) => o.id === id)?.rootId ?? ''];
    return root?.kind === 'container' ? root.children[0] : undefined;
  };

  return {
    /** 木の outer に合わせて窓を開け閉めする。 */
    sync: (): void => {
      const list = opts.doc().outer ?? [];
      for (const o of list) if (!wins.has(o.id)) open(o);
      // ホストの上で離したのに戻らなかった窓（当てられなかったとき）は、見えるように戻す。
      for (const [id, w] of wins) if (id !== overHost && !w.isDestroyed() && w.getOpacity() < 1) w.setOpacity(1);
      for (const [id, w] of wins) {
        if (list.some((o) => o.id === id)) continue;
        closing.add(id);
        if (hinted === id) hinted = undefined;
        w.close();
      }
    },
    idOf: (wc: WebContents): string | undefined => [...wins].find(([, w]) => w.webContents === wc)?.[0],
    all: (): BrowserWindow[] => [...wins.values()].filter((w) => !w.isDestroyed()),
    /** 木の outer の順に並べた外の窓。 */
    ordered: (): BrowserWindow[] =>
      (opts.doc().outer ?? []).flatMap((o) => {
        const w = wins.get(o.id);
        return w && !w.isDestroyed() ? [w] : [];
      }),
    /** アプリを終える。外の窓が閉じても、木から外さない（次に開いたとき元の場所に出す）。 */
    quit: (): void => {
      quitting = true;
    },
    /** relay が真なら、ホストの窓の上でホストの画面へ位置を中継する。plain が真なら、組み込みも中継もせずそのまま動かす。 */
    drag: (id: string, x: number, y: number, ox: number, oy: number, relay: boolean, plain = false): void => {
      const w = wins.get(id);
      if (!w || w.isDestroyed()) return;
      if (w.isMaximized()) w.unmaximize();
      // 拡大率が 125% などの画面では、getBounds の値を setBounds へ戻すたびに端数の丸めで窓が 1px ずつ育つ。大きさは掴んだときの値に留める。
      let size = dragSizes.get(id);
      if (!size) {
        const b = w.getBounds();
        size = { width: b.width, height: b.height };
        dragSizes.set(id, size);
      }
      w.setBounds({ x: Math.round(x - ox), y: Math.round(y - oy), ...size });
      if (plain) return;
      const t = targetAt(id, x, y);
      hint(t?.id, t?.zone);
      if (!t && relay && relayToHost(id, x, y, ox, oy, false)) return;
      leaveHost();
    },
    drop: (id: string, x: number, y: number, ox: number, oy: number, relay: boolean, plain = false): void => {
      dragSizes.delete(id);
      const t = plain ? undefined : targetAt(id, x, y);
      hint(undefined);
      // 入れる先はホストの画面が決めて木へ送る。木が届いて外の窓が閉じるまで、消したままにする。
      if (!plain && !t && relay && relayToHost(id, x, y, ox, oy, true)) return;
      leaveHost();
      const node = tileOf(id);
      const target = t && tileOf(t.id);
      if (node && target) return opts.apply({ type: 'relocate', node, to: { kind: 'dock', target, zone: t.zone } });
      const w = wins.get(id);
      if (w && !w.isDestroyed()) opts.apply({ type: 'outer/bounds', id, bounds: w.getBounds() });
    },
    op: (id: string, op: 'minimize' | 'maximize'): void => {
      const w = wins.get(id);
      if (!w || w.isDestroyed()) return;
      if (op === 'minimize') w.minimize();
      else if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    },
  };
};

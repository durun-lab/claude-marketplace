// ホストの窓の外へ出した窓。木の outer に合わせて OS の窓を開け閉めし、見出しのドラッグで画面の上を動かす。
// ほかの外の窓の上で離したら、その窓の 1 組のタイルにペインかタブとして入れる。
import type { BrowserWindow, WebContents } from 'electron';
import type { Rect } from '@durun-os/sdk';
import { paneZoneAt } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc, OuterWindow, Zone } from '@durun-os/system/types';

type Options = {
  doc: () => LayoutDoc;
  apply: (a: LayoutAction) => void;
  /** 外の窓の OS の窓を作る。シェルを読み込み、見出しの無い窓にする。 */
  create: (o: OuterWindow) => BrowserWindow;
  /** 閉じる窓に載っているペインを逃がす。 */
  release: (w: BrowserWindow) => void;
};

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
    drag: (id: string, x: number, y: number, ox: number, oy: number, plain = false): void => {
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
    },
    drop: (id: string, x: number, y: number, plain = false): void => {
      dragSizes.delete(id);
      const t = plain ? undefined : targetAt(id, x, y);
      hint(undefined);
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

// 自由配置の枠（XP のウィンドウ）。見出しで動かし、8 方向の縁で大きさを変える。
// 見出しを掴んで別の葉の上へ持っていくと、その葉の隣やタブに入る。画面の端へ寄せるとスナップする。
import { useEffect, useState } from 'preact/hooks';
import type { Rect } from '@durun-os/sdk';
import type { ContainerNode, FreeProps, LayoutDoc } from '@durun-os/system';
import { dispatch, iconOf, isLocked, markSwitch, titleOf } from './ctx.ts';
import { actionFor, type Drop, drag, hitTest, showPreview, snapOf } from './drag.ts';
import { onContext } from './Menu.tsx';
import { frameMenu } from './menus.ts';
import { Node } from './Node.tsx';

const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type Edge = (typeof EDGES)[number];

const resized = (r: Rect, edge: Edge, dx: number, dy: number): Rect => {
  let { x, y, width, height } = r;
  if (edge.includes('e')) width += dx;
  if (edge.includes('s')) height += dy;
  if (edge.includes('w')) {
    x += dx;
    width -= dx;
  }
  if (edge.includes('n')) {
    y += dy;
    height -= dy;
  }
  return { x, y, width, height };
};

const TITLE_H = 28;
const GRAB_W = 120;

/** 見出しがデスクトップの中に残るように寄せる。下や右へ出しすぎると、掴めなくなるため。 */
const keepGrabbable = (r: Rect, area: Size | undefined): Rect => {
  if (!area) return r;
  return { ...r, x: Math.min(Math.max(0, r.x), Math.max(0, area.width - GRAB_W)), y: Math.min(Math.max(0, r.y), Math.max(0, area.height - TITLE_H)) };
};

export type Size = { width: number; height: number };
type Props = { doc: LayoutDoc; parent: ContainerNode; id: string; z: number; top: boolean; area?: Size };

export const Frame = ({ doc, parent, id, z, top, area: areaSize }: Props) => {
  const props = parent.props as FreeProps;
  const rect = keepGrabbable(props.rects[id] as Rect, areaSize);
  const max = props.maximized === id;
  const [live, setLive] = useState<Rect | undefined>();
  const r = live ?? rect;
  const set = (a: Parameters<typeof dispatch>[0]): void => dispatch(a);

  const moveTitle = (e: PointerEvent): void => {
    if (isLocked() || (e.target as HTMLElement).closest('button')) return;
    const self = (e.currentTarget as HTMLElement).closest<HTMLElement>('.frame') ?? undefined;
    const area = (self?.parentElement ?? document.body).getBoundingClientRect();
    let target: Drop | undefined;
    const base = max ? { ...rect, x: e.clientX - area.left - rect.width / 2, y: 0 } : rect;
    const at = (dx: number, dy: number): Rect => keepGrabbable({ ...base, x: base.x + dx, y: base.y + dy }, area);
    drag(
      e,
      (dx, dy, ev) => {
        setLive(at(dx, dy));
        target = hitTest(ev.clientX, ev.clientY, { node: id, exclude: self, ownFree: parent.id }) ?? snapOf(area, ev.clientX, ev.clientY);
        showPreview(target);
      },
      (dx, dy) => {
        showPreview(undefined);
        if (!dx && !dy) return setLive(undefined);
        if (target?.kind === 'snap') {
          if (target.rect === 'max') return set({ type: 'maximize', parent: parent.id, child: id, on: true });
          return set({ type: 'move', parent: parent.id, child: id, rect: target.rect });
        }
        const a = target && actionFor(id, target);
        set(a ?? { type: 'move', parent: parent.id, child: id, rect: at(dx, dy) });
      },
    );
  };

  const resize = (e: PointerEvent, edge: Edge): void => {
    if (isLocked()) return;
    e.stopPropagation();
    const at = (dx: number, dy: number): Rect => keepGrabbable(resized(rect, edge, dx, dy), areaSize);
    drag(
      e,
      (dx, dy) => setLive(at(dx, dy)),
      (dx, dy) => (dx || dy ? set({ type: 'move', parent: parent.id, child: id, rect: at(dx, dy) }) : setLive(undefined)),
    );
  };

  // 離したときに戻すと、メインから新しい木が届くまでの 1 コマ、元の位置に跳ねる。届いてから戻す。ドラッグ中に届いた木（手前に出したなど）では戻さない。
  useEffect(() => {
    if (document.body.dataset.dragging !== '1') setLive(undefined);
  }, [doc]);

  const style = max && !live ? { zIndex: z } : { left: r.x, top: r.y, width: r.width, height: r.height, zIndex: z };
  return (
    <section
      data-overlay
      class={`frame${top ? ' top' : ''}${max && !live ? ' max' : ''}${live ? ' moving' : ''}`}
      style={style}
      onPointerDownCapture={() => {
        if (top) return;
        markSwitch();
        set({ type: 'raise', parent: parent.id, child: id });
      }}
    >
      <header
        class="title"
        onPointerDown={moveTitle}
        onDblClick={() => set({ type: 'maximize', parent: parent.id, child: id, on: !max })}
        onContextMenu={onContext(() => frameMenu(doc, parent, id))}
      >
        <span class="title-icon">{iconOf(doc, id)}</span>
        <span class="title-text">{titleOf(doc, id)}</span>
        <button type="button" class="tbtn" title="最小化" onClick={() => set({ type: 'minimize', parent: parent.id, child: id, on: true })}>
          _
        </button>
        <button type="button" class="tbtn" title={max ? '元に戻す' : '最大化'} onClick={() => set({ type: 'maximize', parent: parent.id, child: id, on: !max })}>
          {max ? '❐' : '□'}
        </button>
        <button type="button" class="tbtn close" title="閉じる" onClick={() => set({ type: 'close', node: id })}>
          ×
        </button>
      </header>
      <div class="frame-body">
        <Node doc={doc} id={id} />
      </div>
      {!max && EDGES.map((edge) => <div key={edge} class={`edge edge-${edge}`} onPointerDown={(e) => resize(e, edge)} />)}
    </section>
  );
};

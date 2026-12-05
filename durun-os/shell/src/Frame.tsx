// 自由配置の枠（XP のウィンドウ）。見出しで動かし、8 方向の縁で大きさを変える。
// 見出しを掴んで別の葉の上へ持っていくと、その葉の隣やタブに入る。画面の端へ寄せるとスナップする。
import type { Rect } from '@durun-os/sdk';
import type { ContainerNode, Edge, FreeProps, LayoutDoc } from '@durun-os/system';
import { dispatch, iconOf, markSwitch, titleOf } from './ctx.ts';
import { dragLive, dragResize, keepGrabbable, type Size } from './drag.ts';
import { onContext } from './Menu.tsx';
import { frameMenu } from './menus.ts';
import { Node } from './Node.tsx';

const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

type Props = { doc: LayoutDoc; parent: ContainerNode; id: string; z: number; top: boolean; area?: Size };

export const Frame = ({ doc, parent, id, z, top, area: areaSize }: Props) => {
  const props = parent.props as FreeProps;
  const r = keepGrabbable(props.rects[id] as Rect, areaSize);
  const max = props.maximized === id;
  const set = (a: Parameters<typeof dispatch>[0]): void => dispatch(a);

  /** 見出しを掴むと、掴んでいる間から枠そのものが動き、ほかの葉の上では組み込まれた配置を描く。 */
  const moveTitle = (e: PointerEvent): void => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragLive(e, id);
  };

  /** 縁を掴むと大きさを変える。辺を共有する枠（整列しているとき）は、タイルの仕切りと同じく一緒に動く。 */
  const resize = (e: PointerEvent, edge: Edge): void => {
    e.stopPropagation();
    dragResize(e, parent.id, id, edge);
  };

  const style = max ? { zIndex: z } : { left: r.x, top: r.y, width: r.width, height: r.height, zIndex: z };
  return (
    <section
      data-overlay
      data-frame={id}
      class={`frame${top ? ' top' : ''}${max ? ' max' : ''}`}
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

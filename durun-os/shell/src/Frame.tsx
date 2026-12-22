// 自由配置の枠（XP のウィンドウ）。見出しで動かし、8 方向の縁で大きさを変える。
// 見出しを掴んで別の葉の上へ持っていくと、その葉の隣やタブに入る。画面の端へ寄せるとスナップする。
import { type Rect, TitleBar, TitleButton } from '@durun-os/sdk';
import { type ContainerNode, type Edge, type FreeProps, hasConversation, type LayoutDoc, markUnder, windowContext } from '@durun-os/system';
import { MarkIcon, useMarks } from './attention.tsx';
import { useContextNames } from './contextNames.ts';
import { dispatch, iconOf, markSwitch, outerWin, rootOf, titleOf } from './ctx.ts';
import { dragLive, dragOuter, dragResize, keepGrabbable, type Size } from './drag.ts';
import { onContext } from './Menu.tsx';
import { frameMenu } from './menus.ts';
import { Node } from './Node.tsx';

const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

type Props = { doc: LayoutDoc; parent: ContainerNode; id: string; z: number; top: boolean; area?: Size };

export const Frame = ({ doc, parent, id, z, top, area: areaSize }: Props) => {
  const props = parent.props as FreeProps;
  const r = keepGrabbable(props.rects[id] as Rect, areaSize);
  const max = props.maximized === id;
  const mark = markUnder(doc, id, useMarks());
  // 会話の窓は「コンテキスト名 - 窓の名前」にする（XP の「文書名 - アプリ名」）。
  const names = useContextNames();
  const context = hasConversation(doc, id) ? names.get(windowContext(doc, id) ?? '') : undefined;
  const set = (a: Parameters<typeof dispatch>[0]): void => dispatch(a);
  // 外へ出した窓のただ 1 つの枠は、見出しが OS の窓の見出しを兼ねる。動かす・最大化・最小化は OS の窓に当てる。
  const win = outerWin() && parent.id === rootOf(doc) ? outerWin() : undefined;
  const toggleMax = (): void => (win ? window.shell.win.op(win, 'maximize') : set({ type: 'maximize', parent: parent.id, child: id, on: !max }));
  const minimize = (): void => (win ? window.shell.win.op(win, 'minimize') : set({ type: 'minimize', parent: parent.id, child: id, on: true }));

  /** 見出しを掴むと、掴んでいる間から枠そのものが動き、ほかの葉の上では組み込まれた配置を描く。 */
  const moveTitle = (e: PointerEvent): void => {
    if ((e.target as HTMLElement).closest('button')) return;
    // ダブルクリックは、ポインタを文書の根に捕まえるため見出しの dblclick が届かないので、ここで数える。
    const clicks = { onDouble: toggleMax, menu: () => frameMenu(doc, parent, id) };
    if (win) dragOuter(e, win, clicks);
    else dragLive(e, id, undefined, undefined, clicks);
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
      class={`ui-window frame${top ? ' top' : ' is-inactive'}${max ? ' max is-max' : ''}`}
      style={style}
      onPointerDownCapture={() => {
        if (top) return;
        markSwitch();
        set({ type: 'raise', parent: parent.id, child: id });
      }}
    >
      <TitleBar
        icon={<MarkIcon icon={iconOf(doc, id)} mark={mark} />}
        title={context ? `${context} - ${titleOf(doc, id)}` : titleOf(doc, id)}
        onPointerDown={moveTitle}
        onContextMenu={onContext(() => frameMenu(doc, parent, id))}
        buttons={[
          <TitleButton key="min" kind="min" onClick={minimize} />,
          <TitleButton key="max" kind={max && !win ? 'restore' : 'max'} onClick={toggleMax} />,
          <TitleButton key="close" kind="close" onClick={() => set({ type: 'close', node: id })} />,
        ]}
      />
      <div class="ui-window-body frame-body">
        <Node doc={doc} id={id} />
      </div>
      {!max && EDGES.map((edge) => <div key={edge} class={`edge edge-${edge}`} onPointerDown={(e) => resize(e, edge)} />)}
    </section>
  );
};

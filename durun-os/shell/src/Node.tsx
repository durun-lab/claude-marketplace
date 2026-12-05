// 木のノードを並べ方ごとに描く。葉の中身は置き場から移してくるので、並べ替えてもアプリは作り直されない。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ContainerNode, FreeProps, GridProps, LayoutDoc, SplitProps, TabsProps } from '@durun-os/system';
import { dispatch, iconOf, isLocked, markSwitch, shellState, titleOf, useSetting } from './ctx.ts';
import { drag, dragLive, type Size } from './drag.ts';
import { Frame } from './Frame.tsx';

import { LeafHost } from './Leaf.tsx';
import { onContext, openMenu } from './Menu.tsx';
import { appItems, containerMenu, desktopMenu, leafMenu } from './menus.ts';

/** 枝の子を描く。葉には、枠の見出しが無いときだけ細い見出しを付ける。 */
const Child = ({ doc, id }: { doc: LayoutDoc; id: string }) => {
  const n = doc.nodes[id];
  if (n?.kind === 'leaf') return <LeafHost node={n} caption />;
  return <Node doc={doc} id={id} />;
};

const Free = ({ doc, node }: { doc: LayoutDoc; node: ContainerNode }) => {
  const props = node.props as FreeProps;
  const shown = props.order.filter((c) => !props.minimized?.includes(c));
  const top = shown.at(-1);
  const ref = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Size | undefined>();
  // 窓を縮めても枠の見出しが外へ出ないよう、大きさを見て枠に渡す。
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setArea({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // ホストの窓の大きさが変わったら、整列した枠を新しい大きさへ伸ばしてもらう。undo で前の大きさの配置に戻ったときも合わせ直す。
  const desk = doc.workspaces.some((w) => w.rootId === node.id);
  const known = (shellState.doc.nodes[node.id] as ContainerNode | undefined)?.props as FreeProps | undefined;
  const follow = useSetting('windows.fitOnResize') !== false;
  useEffect(() => {
    if (!follow || !desk || !area || !area.width || !area.height) return;
    if (known?.area?.width === area.width && known.area.height === area.height) return;
    dispatch({ type: 'fit', parent: node.id, area });
  }, [follow, desk, area, known?.area?.width, known?.area?.height]);
  return (
    <div
      ref={ref}
      class="free"
      data-drop="free"
      data-node={node.id}
      onContextMenu={(e) => {
        if (e.target !== e.currentTarget) return;
        const area = (e.currentTarget as HTMLElement).getBoundingClientRect();
        onContext(() => desktopMenu(doc, node, area, { x: e.clientX, y: e.clientY }))(e);
      }}
    >
      {node.children.length === 0 && <div class="free-hint">右クリックか「スタート」から開く。ほかの葉の見出しをここへ落とすと浮かせられる</div>}
      {node.children
        .filter((c) => shown.includes(c))
        .map((c) => (
          <Frame key={c} doc={doc} parent={node} id={c} z={shown.indexOf(c) + 1} top={c === top} area={area} />
        ))}
    </div>
  );
};

const Split = ({ doc, node }: { doc: LayoutDoc; node: ContainerNode }) => {
  const props = node.props as SplitProps;
  const [live, setLive] = useState<number[] | undefined>();
  const box = useRef<HTMLDivElement>(null);
  const ratios = live ?? props.ratios;
  const row = props.dir === 'row';
  const resize = (e: PointerEvent, i: number): void => {
    if (isLocked()) return;
    const size = row ? (box.current?.clientWidth ?? 1) : (box.current?.clientHeight ?? 1);
    const at = (dx: number, dy: number): number[] => {
      const d = (row ? dx : dy) / size;
      return props.ratios.map((r, j) => (j === i ? r + d : j === i + 1 ? r - d : r));
    };
    drag(e, (dx, dy) => setLive(at(dx, dy)), (dx, dy) => (dx || dy ? dispatch({ type: 'ratios', parent: node.id, ratios: at(dx, dy) }) : setLive(undefined)));
  };
  /** 仕切りをダブルクリックすると、両隣を同じ大きさにする。 */
  const even = (i: number): void => {
    const sum = (props.ratios[i] ?? 0) + (props.ratios[i + 1] ?? 0);
    dispatch({ type: 'ratios', parent: node.id, ratios: props.ratios.map((r, j) => (j === i || j === i + 1 ? sum / 2 : r)) });
  };
  useEffect(() => {
    if (document.body.dataset.dragging !== '1') setLive(undefined);
  }, [doc]);
  return (
    <div class={`split ${props.dir}`} ref={box}>
      {node.children.flatMap((c, i) => [
        ...(i > 0
          ? [<div key={`d${c}`} class="divider" title="ドラッグで比率、ダブルクリックで揃える。右クリックで並べ方" onPointerDown={(e) => resize(e, i - 1)} onDblClick={() => even(i - 1)} onContextMenu={onContext(() => containerMenu(doc, node))} />]
          : []),
        <div key={c} class="cell" style={{ flex: `${ratios[i]} 1 0` }}>
          <Child doc={doc} id={c} />
        </div>,
      ])}
    </div>
  );
};

const Tabs = ({ doc, node }: { doc: LayoutDoc; node: ContainerNode }) => {
  const active = (node.props as TabsProps).active;
  const select = (c: string): void => {
    if (c === active) return;
    markSwitch();
    dispatch({ type: 'activeTab', parent: node.id, child: c });
  };
  return (
    <div class="ui-tabs tabs">
      <div class="ui-tablist tabstrip" role="tablist" data-drop="tabbar" data-node={node.id} onContextMenu={onContext(() => containerMenu(doc, node))}>
        {node.children.map((c) => {
          const label = `${iconOf(doc, c)} ${titleOf(doc, c)}`;
          return (
            <div
              key={c}
              class="ui-tab tab"
              role="tab"
              aria-selected={c === active}
              onPointerDown={(e) => dragLive(e, c, () => select(c), (e.currentTarget as HTMLElement).closest('.tabs')?.querySelector<HTMLElement>('.tab-body') ?? undefined)}
              onAuxClick={(e) => e.button === 1 && dispatch({ type: 'close', node: c })}
              onContextMenu={onContext(() => (doc.nodes[c]?.kind === 'leaf' ? leafMenu(doc, c) : containerMenu(doc, doc.nodes[c] as ContainerNode)))}
            >
              <span class="tab-label">{label}</span>
              <button type="button" class="tab-close" title="閉じる" onPointerDown={(e) => e.stopPropagation()} onClick={() => dispatch({ type: 'close', node: c })}>
                ×
              </button>
            </div>
          );
        })}
        <button
          type="button"
          class="tab-add"
          title="タブを足す"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu(r.left, r.bottom, appItems((app) => dispatch({ type: 'open', app, intent: { action: 'view', type: app }, to: { kind: 'dock', target: node.id, zone: 'center' } })));
          }}
        >
          +
        </button>
      </div>
      <div class="ui-tabpanel tab-body" role="tabpanel">{active && (doc.nodes[active]?.kind === 'leaf' ? <LeafHost node={doc.nodes[active] as never} /> : <Node doc={doc} id={active} />)}</div>
    </div>
  );
};

const Grid = ({ doc, node }: { doc: LayoutDoc; node: ContainerNode }) => {
  const cols = (node.props as GridProps).cols;
  return (
    <div class="grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} onContextMenu={(e) => e.target === e.currentTarget && onContext(() => containerMenu(doc, node))(e)}>
      {node.children.map((c) => (
        <div key={c} class="cell">
          <Child doc={doc} id={c} />
        </div>
      ))}
    </div>
  );
};

export const Node = ({ doc, id }: { doc: LayoutDoc; id: string }) => {
  const n = doc.nodes[id];
  if (!n) return null;
  if (n.kind === 'leaf') return <LeafHost node={n} />;
  if (n.children.length === 0 && n.layout !== 'free')
    return (
      <div class="empty-box" onContextMenu={onContext(() => containerMenu(shellState.doc, n))}>
        空のまとまり。右クリックで加える
      </div>
    );
  switch (n.layout) {
    case 'free':
      return <Free doc={doc} node={n} />;
    case 'split':
      return <Split doc={doc} node={n} />;
    case 'tabs':
      return <Tabs doc={doc} node={n} />;
    case 'grid':
      return <Grid doc={doc} node={n} />;
  }
};

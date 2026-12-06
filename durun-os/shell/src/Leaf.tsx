// 葉。アプリの要素は置き場（system の showLeaf）が持ち続け、ここは出す場所と見出しだけを描く。
import { useLayoutEffect, useRef } from 'preact/hooks';
import { TitleBar, TitleButton } from '@durun-os/sdk';
import { apps, EMPTY_APP, hideLeaf, type LeafNode, showLeaf } from '@durun-os/system';
import { dispatch, leafTitle, shellState } from './ctx.ts';
import { dragLive } from './drag.ts';
import { onContext, openMenu } from './Menu.tsx';
import { appItems, leafMenu } from './menus.ts';

/** 中身を選んでいない葉。どのアプリを置くかを選ばせる（Blender の、枠と中身の種類を分ける考え）。 */
const EmptyLeaf = ({ node }: { node: LeafNode }) => (
  <div class="leaf empty-leaf">
    <div class="empty-title">ここに置くアプリを選ぶ</div>
    <div class="empty-grid">
      {apps().map((a) => (
        <button type="button" key={a.manifest.id} class="empty-app" onClick={() => dispatch({ type: 'setApp', leaf: node.id, app: a.manifest.id, intent: { action: 'view', type: a.manifest.id } })}>
          <span class="empty-icon">{a.manifest.icon}</span>
          <span>{a.manifest.title}</span>
        </button>
      ))}
    </div>
    <div class="empty-note">ほかの葉の見出しやタブをここへ落としても置ける</div>
  </div>
);

/** split やグリッドの中の葉に付ける細い見出し。掴むと動かせ、アイコンからアプリを替えられる。 */
const Caption = ({ node }: { node: LeafNode }) => {
  const t = leafTitle(node.app);
  const at = (e: MouseEvent): DOMRect => (e.currentTarget as HTMLElement).getBoundingClientRect();
  return (
    <TitleBar
      small
      title={
        <button
          type="button"
          class="cap-app"
          title="アプリを替える"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = at(e);
            openMenu(r.left, r.bottom, appItems((app) => dispatch({ type: 'setApp', leaf: node.id, app, intent: { action: 'view', type: app } })));
          }}
        >
          {t.icon} {t.title} ▾
        </button>
      }
      onPointerDown={(e) => dragLive(e, node.id, undefined, (e.currentTarget as HTMLElement).closest<HTMLElement>('.leaf-box') ?? undefined, { menu: () => leafMenu(shellState.doc, node.id) })}
      onContextMenu={onContext(() => leafMenu(shellState.doc, node.id))}
      buttons={[
        <TitleButton
          key="menu"
          kind="menu"
          onClick={(e) => {
            const r = at(e);
            openMenu(r.left, r.bottom, leafMenu(shellState.doc, node.id));
          }}
        />,
        <TitleButton key="close" kind="close" onClick={() => dispatch({ type: 'close', node: node.id })} />,
      ]}
    />
  );
};

export const LeafHost = ({ node, caption }: { node: LeafNode; caption?: boolean }) => {
  const ref = useRef<HTMLDivElement>(null);
  const empty = node.app === EMPTY_APP;
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot || empty) return undefined;
    showLeaf(slot, node.id, node.app, node.intent, shellState.boot, dispatch);
    return () => hideLeaf(slot, node.id);
  }, [node.id, node.app]);
  return (
    <div class="leaf-box">
      {caption && <Caption node={node} />}
      <div class="leaf-slot" ref={ref} data-drop="leaf" data-node={node.id}>
        {empty && <EmptyLeaf node={node} />}
      </div>
    </div>
  );
};

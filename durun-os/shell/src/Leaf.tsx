// 葉。アプリの要素は置き場（system の showLeaf）が持ち続け、ここは出す場所と見出しだけを描く。
import { useLayoutEffect, useRef } from 'preact/hooks';
import { apps, EMPTY_APP, hideLeaf, type LeafNode, showLeaf } from '@durun-os/system';
import { dispatch, leafTitle, shellState } from './ctx.ts';
import { dragNode } from './drag.ts';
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
  return (
    <div class="leaf-caption" onPointerDown={(e) => dragNode(e, node.id, `${t.icon} ${t.title}`, undefined, (e.currentTarget as HTMLElement).closest<HTMLElement>('.leaf-box') ?? undefined)} onContextMenu={onContext(() => leafMenu(shellState.doc, node.id))}>
      <button
        type="button"
        class="cap-app"
        title="アプリを替える"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(r.left, r.bottom, appItems((app) => dispatch({ type: 'setApp', leaf: node.id, app, intent: { action: 'view', type: app } })));
        }}
      >
        {t.icon} {t.title} ▾
      </button>
      <span class="cap-fill" />
      <button
        type="button"
        class="tbtn small"
        title="メニュー"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(r.left, r.bottom, leafMenu(shellState.doc, node.id));
        }}
      >
        ⋯
      </button>
      <button type="button" class="tbtn small close" title="閉じる" onPointerDown={(e) => e.stopPropagation()} onClick={() => dispatch({ type: 'close', node: node.id })}>
        ×
      </button>
    </div>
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

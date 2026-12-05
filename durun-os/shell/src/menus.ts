// 右クリックのメニューの中身。どの項目も木のアクションを 1 つ送るだけにする。
import type { Intent, Rect } from '@durun-os/sdk';
import { activeWorkspace, apps, type ContainerLayout, type ContainerNode, type FreeProps, type GridProps, type LayoutDoc, MAX_COLS, parentOf, type SplitProps, workspaceOf, type WorkspacePreset, type Zone } from '@durun-os/system';
import { dispatch, leafTitle, markSwitch } from './ctx.ts';
import type { MenuItem } from './Menu.tsx';

const intentFor = (app: string): Intent => ({ action: 'view', type: app });

export const appItems = (pick: (app: string) => void): MenuItem[] =>
  apps().map((a) => ({ label: `${a.manifest.title}${a.manifest.compat ? '（互換）' : ''}`, icon: a.manifest.icon, onSelect: () => pick(a.manifest.id) }));

const LAYOUTS: { label: string; icon: string; layout: ContainerLayout; dir?: SplitProps['dir'] }[] = [
  { label: '左右に並べる', icon: '▥', layout: 'split', dir: 'row' },
  { label: '上下に並べる', icon: '▤', layout: 'split', dir: 'column' },
  { label: 'タブにまとめる', icon: '▭', layout: 'tabs' },
  { label: 'グリッド', icon: '▦', layout: 'grid' },
  { label: '自由配置', icon: '❐', layout: 'free' },
];

/** 子を保ったまま並べ方を替える項目（i3 の layout toggle）。 */
export const layoutItems = (n: ContainerNode): MenuItem[] => {
  const items: MenuItem[] = LAYOUTS.map((l) => ({
    label: l.label,
    icon: l.icon,
    checked: n.layout === l.layout && (l.layout !== 'split' || (n.props as SplitProps).dir === l.dir),
    onSelect: () => dispatch({ type: 'relayout', node: n.id, layout: l.layout, dir: l.dir }),
  }));
  if (n.layout === 'grid') {
    const cols = (n.props as GridProps).cols;
    items.push('sep', { label: '列の数', items: Array.from({ length: MAX_COLS }, (_, i) => ({ label: `${i + 1} 列`, checked: cols === i + 1, onSelect: () => dispatch({ type: 'gridCols', parent: n.id, cols: i + 1 }) })) });
  }
  return items;
};

/** 一番近い自由配置の枝。浮かせる先に使う。 */
const nearestFree = (doc: LayoutDoc, id: string): ContainerNode | undefined => {
  for (let p = parentOf(doc, id); p; p = parentOf(doc, p.id)) if (p.layout === 'free') return p;
  return undefined;
};

const sendItems = (doc: LayoutDoc, node: string): MenuItem[] => {
  const here = workspaceOf(doc, node);
  return [
    ...doc.workspaces.map((w) => ({ label: w.name, disabled: w.id === here, onSelect: () => dispatch({ type: 'ws/send', node, id: w.id }) })),
    'sep' as const,
    { label: '新しい作業場', onSelect: () => sendToNew(doc, node) },
  ];
};

/** 新しい空の作業場を作ってから、そこへ送る。作業場の id はメインが決めるので、届いた木から拾う。 */
const sendToNew = (doc: LayoutDoc, node: string): void => {
  const before = new Set(doc.workspaces.map((w) => w.id));
  pendingSend = { node, before };
  dispatch({ type: 'ws/add', name: `作業場 ${doc.workspaces.length + 1}`, preset: 'free' });
};
let pendingSend: { node: string; before: Set<string> } | undefined;
/** 木が届いたら呼ぶ。新しい作業場へ送る途中なら続きを送る。 */
export const onDocArrived = (doc: LayoutDoc): void => {
  if (!pendingSend) return;
  const ws = doc.workspaces.find((w) => !pendingSend?.before.has(w.id));
  if (ws) dispatch({ type: 'ws/send', node: pendingSend.node, id: ws.id });
  pendingSend = undefined;
};

const openNear = (target: string, zone: Zone): MenuItem[] => appItems((app) => dispatch({ type: 'open', app, intent: intentFor(app), to: { kind: 'dock', target, zone } }));

/** 葉（と、枠の中身の枝）を分けて開く項目。 */
const splitItems = (target: string): MenuItem[] => [
  { label: '右に開く', icon: '◨', items: openNear(target, 'right') },
  { label: '下に開く', icon: '⬓', items: openNear(target, 'bottom') },
  { label: 'タブで開く', icon: '▭', items: openNear(target, 'center') },
];

export const leafMenu = (doc: LayoutDoc, leaf: string): MenuItem[] => {
  const n = doc.nodes[leaf];
  if (n?.kind !== 'leaf') return [];
  const p = parentOf(doc, leaf);
  const free = nearestFree(doc, leaf);
  const items: MenuItem[] = [
    { label: 'アプリを替える', icon: leafTitle(n.app).icon, items: appItems((app) => dispatch({ type: 'setApp', leaf, app, intent: intentFor(app) })) },
    ...splitItems(leaf),
    'sep',
  ];
  if (p && p.layout !== 'free' && free) items.push({ label: '浮かせる', icon: '❐', onSelect: () => dispatch({ type: 'relocate', node: leaf, to: { kind: 'append', parent: free.id } }) });
  items.push({ label: '別の作業場へ', icon: '⇄', items: sendItems(doc, leaf) });
  if (p && p.layout !== 'free') items.push({ label: 'まとまりの並べ方', icon: '▦', items: layoutItems(p) });
  items.push('sep', { label: '閉じる', icon: '✕', onSelect: () => dispatch({ type: 'close', node: leaf }) });
  return items;
};

export const frameMenu = (doc: LayoutDoc, parent: ContainerNode, child: string): MenuItem[] => {
  const props = parent.props as FreeProps;
  const n = doc.nodes[child];
  const max = props.maximized === child;
  const items: MenuItem[] = [
    { label: max ? '元のサイズに戻す' : '最大化', icon: max ? '❐' : '□', onSelect: () => dispatch({ type: 'maximize', parent: parent.id, child, on: !max }) },
    { label: '最小化', icon: '_', onSelect: () => dispatch({ type: 'minimize', parent: parent.id, child, on: true }) },
    'sep',
  ];
  if (n?.kind === 'container') items.push({ label: '並べ方', icon: '▦', items: layoutItems(n) });
  else if (n?.kind === 'leaf') items.push({ label: 'アプリを替える', icon: leafTitle(n.app).icon, items: appItems((app) => dispatch({ type: 'setApp', leaf: child, app, intent: intentFor(app) })) });
  items.push(...splitItems(child), 'sep', { label: '別の作業場へ', icon: '⇄', items: sendItems(doc, child) }, 'sep', { label: '閉じる', icon: '✕', onSelect: () => dispatch({ type: 'close', node: child }) });
  return items;
};

/** 枝（split・tabs・grid）の上での項目。 */
export const containerMenu = (doc: LayoutDoc, n: ContainerNode): MenuItem[] => [
  { label: '並べ方', icon: '▦', items: layoutItems(n) },
  { label: '加える', icon: '+', items: appItems((app) => dispatch({ type: 'open', app, intent: intentFor(app), to: n.layout === 'tabs' || n.layout === 'grid' ? { kind: 'dock', target: n.id, zone: 'center' } : { kind: 'append', parent: n.id } })) },
  'sep',
  { label: '別の作業場へ', icon: '⇄', items: sendItems(doc, n.id), disabled: !parentOf(doc, n.id) },
  { label: 'まとめて閉じる', icon: '✕', disabled: !parentOf(doc, n.id), onSelect: () => dispatch({ type: 'close', node: n.id }) },
];

export const desktopMenu = (doc: LayoutDoc, free: ContainerNode, area: DOMRect, at: { x: number; y: number }): MenuItem[] => {
  const ws = activeWorkspace(doc);
  const items: MenuItem[] = [
    {
      label: 'ここに開く',
      icon: '+',
      items: apps().map((a) => ({
        label: a.manifest.title,
        icon: a.manifest.icon,
        onSelect: () => dispatch({ type: 'open', app: a.manifest.id, intent: intentFor(a.manifest.id), to: { kind: 'float', parent: free.id, rect: { x: at.x - area.left, y: at.y - area.top, width: a.manifest.defaultSize[0], height: a.manifest.defaultSize[1] } } }),
      })),
    },
    'sep',
    ...tileItems(free.id, area),
  ];
  if (ws.rootId === free.id) items.push('sep', { label: 'デスクトップの並べ方', icon: '▦', items: layoutItems(free) });
  return items;
};

export const tileItems = (parent: string, area: DOMRect): MenuItem[] => {
  const rect: Rect = { x: 0, y: 0, width: area.width, height: area.height };
  return [
    { label: '重ねて表示', icon: '❐', onSelect: () => dispatch({ type: 'tile', parent, area: rect, how: 'cascade' }) },
    { label: '左右に並べて表示', icon: '▥', onSelect: () => dispatch({ type: 'tile', parent, area: rect, how: 'columns' }) },
    { label: '上下に並べて表示', icon: '▤', onSelect: () => dispatch({ type: 'tile', parent, area: rect, how: 'rows' }) },
  ];
};

const PRESETS: { label: string; icon: string; preset: WorkspacePreset }[] = [
  { label: '空のデスクトップ', icon: '❐', preset: 'free' },
  { label: '左右 2 つ', icon: '▥', preset: 'columns' },
  { label: 'タブ', icon: '▭', preset: 'tabs' },
  { label: 'グリッド 2×2', icon: '▦', preset: 'grid' },
];

export const presetItems = (doc: LayoutDoc): MenuItem[] => [
  ...PRESETS.map((p) => ({
    label: p.label,
    icon: p.icon,
    onSelect: () => {
      markSwitch();
      dispatch({ type: 'ws/add', name: `作業場 ${doc.workspaces.length + 1}`, preset: p.preset });
    },
  })),
  'sep',
  { label: '今の作業場を複製', icon: '⧉', onSelect: () => dispatch({ type: 'ws/duplicate', id: activeWorkspace(doc).id }) },
];

export const workspaceMenu = (doc: LayoutDoc, id: string, rename: () => void): MenuItem[] => {
  const ws = doc.workspaces.find((w) => w.id === id);
  const root = ws && doc.nodes[ws.rootId];
  return [
    { label: '名前を変える', icon: '✎', onSelect: rename },
    { label: '複製', icon: '⧉', onSelect: () => dispatch({ type: 'ws/duplicate', id }) },
    ...(root?.kind === 'container' ? [{ label: '並べ方', icon: '▦', items: layoutItems(root) }] : []),
    'sep',
    { label: '削除', icon: '✕', disabled: doc.workspaces.length === 1, onSelect: () => dispatch({ type: 'ws/remove', id }) },
  ];
};

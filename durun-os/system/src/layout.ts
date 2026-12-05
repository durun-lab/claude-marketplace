// レイアウトの木。権威はメインに置き、画面は写しを描く。素の TS で書き、Electron にも DOM にも依存しない。
import type { Intent, Rect } from '@durun-os/sdk';
import { cascadeRect, clampRect, MAX_COLS, MIN_RATIO, opsOf } from './containers.ts';
import { cloneSubtree, closeNode, containerOf, dropSubtree, isRoot, type NewId, parentOf, place, relocate, workspaceOf } from './tree.ts';
import { type ContainerNode, EMPTY_APP, type FreeProps, type LayoutAction, type LayoutDoc, type LayoutNode, type SplitProps, type Workspace } from './types.ts';

export { parentOf, workspaceOf, within } from './tree.ts';

const leaf = (id: string, app: string, intent: Intent = { action: 'view', type: app }): LayoutNode => ({ id, kind: 'leaf', app, intent });
const box = (id: string, layout: ContainerNode['layout'], children: string[], props?: ContainerNode['props']): ContainerNode => ({ id, kind: 'container', layout, children, props: props ?? opsOf(layout).init(children) });

export const defaultDoc = (): LayoutDoc => ({
  version: 2,
  windows: [{ bounds: { x: 80, y: 60, width: 1360, height: 860 }, workspace: 'ws1' }],
  workspaces: [
    { id: 'ws1', name: 'デスクトップ 1', rootId: 'desk' },
    { id: 'ws2', name: 'デスクトップ 2', rootId: 'desk2' },
  ],
  nodes: {
    desk: box('desk', 'free', ['work', 'notes'], {
      rects: { work: { x: 16, y: 16, width: 960, height: 620 }, notes: { x: 1000, y: 40, width: 320, height: 360 } },
      order: ['work', 'notes'],
    } satisfies FreeProps),
    work: box('work', 'split', ['chat', 'pane1'], { dir: 'row', ratios: [0.42, 0.58] } satisfies SplitProps),
    chat: leaf('chat', 'session-chat', { action: 'view', type: 'session' }),
    pane1: leaf('pane1', 'browser', { action: 'view', type: 'url', target: 'https://example.com/' }),
    notes: leaf('notes', 'notes', { action: 'view', type: 'notes' }),
    // タイル型は、枠を 1 つ最大化して中を分けたものとして表す。
    desk2: box('desk2', 'free', ['tile'], { rects: { tile: { x: 40, y: 40, width: 900, height: 600 } }, order: ['tile'], maximized: 'tile' } satisfies FreeProps),
    tile: box('tile', 'split', ['tileTabs', 'tileRight'], { dir: 'row', ratios: [0.5, 0.5] } satisfies SplitProps),
    tileTabs: box('tileTabs', 'tabs', ['notes2', 'empty1'], { active: 'notes2' }),
    notes2: leaf('notes2', 'notes', { action: 'view', type: 'notes' }),
    empty1: leaf('empty1', EMPTY_APP),
    tileRight: box('tileRight', 'split', ['empty2', 'empty3'], { dir: 'column', ratios: [0.5, 0.5] } satisfies SplitProps),
    empty2: leaf('empty2', EMPTY_APP),
    empty3: leaf('empty3', EMPTY_APP),
  },
});

type DocV1 = { version: 1; windows: { rootId: string; bounds: Rect }[]; nodes: Record<string, LayoutNode> };

/** 根が自由配置でないデスクトップは、元の根を最大化した枠 1 つに包む。タイル型は、枠を最大化したものと同じに扱う。 */
const freeRoots = (d: LayoutDoc): LayoutDoc => {
  if (!d.workspaces?.every((w) => d.nodes?.[w.rootId])) return d;
  let next = d;
  for (const w of d.workspaces) {
    const root = d.nodes[w.rootId];
    if (root?.kind === 'container' && root.layout === 'free') continue;
    const id = `${w.rootId}-desk`;
    const props: FreeProps = { rects: { [w.rootId]: cascadeRect(0) }, order: [w.rootId], maximized: w.rootId };
    next = { ...next, nodes: { ...next.nodes, [id]: box(id, 'free', [w.rootId], props) }, workspaces: next.workspaces.map((s) => (s.id === w.id ? { ...s, rootId: id } : s)) };
  }
  return next;
};

/** 古い版の木を今の版に上げる。上げられない形はそのまま返し、validate に落としてもらう。 */
export const migrate = (doc: unknown): unknown => {
  const d = doc as DocV1 | LayoutDoc;
  if (d?.version === 2) return freeRoots(d);
  if (d?.version !== 1 || !Array.isArray(d.windows)) return doc;
  const workspaces = d.windows.map((w, i) => ({ id: `ws${i + 1}`, name: `デスクトップ ${i + 1}`, rootId: w.rootId }));
  return freeRoots({ version: 2, windows: d.windows.slice(0, 1).map((w) => ({ bounds: w.bounds, workspace: 'ws1' })), workspaces, nodes: d.nodes });
};

/** 親が 1 つ、循環なし、宙に浮いた id なし、props と子が合う。どれかが崩れていたら理由を返す。 */
export const validate = (doc: unknown): string | undefined => {
  const d = doc as LayoutDoc;
  if (d?.version !== 2 || !Array.isArray(d.windows) || !Array.isArray(d.workspaces) || !d.workspaces.length || typeof d.nodes !== 'object' || !d.nodes) return '形が違う';
  if (d.windows.some((w) => !d.workspaces.some((s) => s.id === w.workspace))) return '窓が無いデスクトップを指している';
  const parentMap = new Map<string, string>();
  for (const n of Object.values(d.nodes)) {
    if (n.kind !== 'container') continue;
    for (const c of n.children) {
      if (!d.nodes[c]) return `${n.id} の子 ${c} が無い`;
      if (parentMap.has(c)) return `${c} の親が 2 つある`;
      parentMap.set(c, n.id);
    }
    const ops = opsOf(n.layout);
    if (!ops) return `${n.id}: 知らない並べ方 ${n.layout}`;
    const why = ops.check(n.props as never, n.children);
    if (why) return `${n.id}: ${why}`;
  }
  const roots = new Set(d.workspaces.map((w) => w.rootId));
  if (roots.size !== d.workspaces.length) return '根を共有するデスクトップがある';
  for (const r of roots) {
    const n = d.nodes[r];
    if (n?.kind !== 'container' || n.layout !== 'free') return `デスクトップの根 ${r} が自由配置でない`;
  }
  for (const id of Object.keys(d.nodes)) {
    if (roots.has(id) === parentMap.has(id)) return `${id} は根でも子でもないか、両方`;
    const seen = new Set<string>();
    for (let cur: string | undefined = id; cur; cur = parentMap.get(cur)) {
      if (seen.has(cur)) return `${id} から循環している`;
      seen.add(cur);
    }
  }
  return undefined;
};

const put = (doc: LayoutDoc, node: LayoutNode): LayoutDoc => ({ ...doc, nodes: { ...doc.nodes, [node.id]: node } });

const updateFree = (doc: LayoutDoc, parent: string, child: string, fn: (p: FreeProps) => FreeProps | undefined): LayoutDoc => {
  const p = containerOf(doc, parent, 'free');
  if (!p?.children.includes(child)) return doc;
  const props = fn(p.props as FreeProps);
  return props ? put(doc, { ...p, props }) : doc;
};

const toTop = (order: string[], child: string): string[] => [...order.filter((c) => c !== child), child];

/** 子を保ったまま並べ方を替える。前の並べ方の props は memo に残し、戻したときに使う。 */
const relayout = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'relayout' }>): LayoutDoc => {
  const n = containerOf(doc, a.node);
  // デスクトップの根は自由配置のまま。
  if (!n || isRoot(doc, n.id) || (n.layout === a.layout && (a.layout !== 'split' || (n.props as SplitProps).dir === a.dir))) return doc;
  const memo = { ...n.memo, [n.layout]: n.props };
  let props = opsOf(a.layout).init(n.children, memo[a.layout] as never);
  if (a.layout === 'split') props = { ...(props as SplitProps), dir: a.dir ?? 'row' };
  return put(doc, { ...n, layout: a.layout, props, memo });
};

const tile = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'tile' }>): LayoutDoc => {
  const p = containerOf(doc, a.parent, 'free');
  if (!p) return doc;
  const props = p.props as FreeProps;
  const shown = props.order.filter((c) => !props.minimized?.includes(c));
  const n = shown.length || 1;
  const rects = { ...props.rects };
  shown.forEach((c, i) => {
    if (a.how === 'cascade') rects[c] = cascadeRect(i);
    else if (a.how === 'columns') rects[c] = clampRect({ x: (a.area.width / n) * i, y: 0, width: a.area.width / n, height: a.area.height });
    else rects[c] = clampRect({ x: 0, y: (a.area.height / n) * i, width: a.area.width, height: a.area.height / n });
  });
  return put(doc, { ...p, props: { ...props, rects, maximized: undefined } });
};

const reduceTree = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => {
  switch (a.type) {
    case 'move':
      return updateFree(doc, a.parent, a.child, (p) => ({ ...p, rects: { ...p.rects, [a.child]: clampRect(a.rect) }, maximized: p.maximized === a.child ? undefined : p.maximized }));
    case 'raise':
      return updateFree(doc, a.parent, a.child, (p) => (p.order.at(-1) === a.child && !p.minimized?.includes(a.child) ? undefined : { ...p, order: toTop(p.order, a.child), minimized: p.minimized?.filter((c) => c !== a.child) }));
    case 'minimize':
      return updateFree(doc, a.parent, a.child, (p) => ({ ...p, minimized: a.on ? [...(p.minimized ?? []).filter((c) => c !== a.child), a.child] : p.minimized?.filter((c) => c !== a.child), order: a.on ? p.order : toTop(p.order, a.child) }));
    case 'maximize':
      return updateFree(doc, a.parent, a.child, (p) => ({ ...p, maximized: a.on ? a.child : undefined, order: toTop(p.order, a.child) }));
    case 'ratios': {
      const p = containerOf(doc, a.parent, 'split');
      if (!p || a.ratios.length !== p.children.length || a.ratios.some((r) => r < MIN_RATIO)) return doc;
      const sum = a.ratios.reduce((s, r) => s + r, 0);
      return put(doc, { ...p, props: { ...(p.props as SplitProps), ratios: a.ratios.map((r) => r / sum) } });
    }
    case 'open': {
      const id = newId();
      const next = place(put(doc, leaf(id, a.app, a.intent)), id, a.to, newId);
      return parentOf(next, id) ? next : doc;
    }
    case 'relocate':
      return relocate(doc, a.node, a.to, newId);
    case 'close':
      return closeNode(doc, a.node);
    case 'intent': {
      const n = doc.nodes[a.leaf];
      return n?.kind === 'leaf' ? put(doc, { ...n, intent: a.intent }) : doc;
    }
    case 'setApp': {
      const n = doc.nodes[a.leaf];
      return n?.kind === 'leaf' ? put(doc, { ...n, app: a.app, intent: a.intent }) : doc;
    }
    case 'relayout':
      return relayout(doc, a);
    case 'activeTab': {
      const p = containerOf(doc, a.parent, 'tabs');
      return p?.children.includes(a.child) ? put(doc, { ...p, props: { active: a.child } }) : doc;
    }
    case 'gridCols': {
      const p = containerOf(doc, a.parent, 'grid');
      return p && a.cols >= 1 && a.cols <= MAX_COLS ? put(doc, { ...p, props: { cols: a.cols } }) : doc;
    }
    case 'tile':
      return tile(doc, a);
    default:
      return reduceWorkspace(doc, a, newId);
  }
};

const reduceWorkspace = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => {
  const showing = (d: LayoutDoc, id: string): LayoutDoc => ({ ...d, windows: d.windows.map((w, i) => (i === 0 ? { ...w, workspace: id } : w)) });
  switch (a.type) {
    case 'ws/add': {
      // 新しいデスクトップは空の自由配置。タイル型は、枠を最大化すれば同じになる。
      const root = box(newId(), 'free', []);
      const ws: Workspace = { id: newId(), name: a.name, rootId: root.id };
      return showing({ ...doc, nodes: { ...doc.nodes, [root.id]: root }, workspaces: [...doc.workspaces, ws] }, ws.id);
    }
    case 'ws/switch':
      return doc.workspaces.some((w) => w.id === a.id) && doc.windows[0]?.workspace !== a.id ? showing(doc, a.id) : doc;
    case 'ws/rename':
      return { ...doc, workspaces: doc.workspaces.map((w) => (w.id === a.id ? { ...w, name: a.name.trim() || w.name } : w)) };
    case 'ws/remove': {
      const i = doc.workspaces.findIndex((w) => w.id === a.id);
      const ws = doc.workspaces[i];
      if (!ws || doc.workspaces.length === 1) return doc;
      const workspaces = doc.workspaces.filter((w) => w.id !== a.id);
      const next = { ...dropSubtree(doc, ws.rootId), workspaces };
      const fallback = (workspaces[Math.max(0, i - 1)] as Workspace).id;
      return { ...next, windows: next.windows.map((w) => (w.workspace === a.id ? { ...w, workspace: fallback } : w)) };
    }
    case 'ws/duplicate': {
      const i = doc.workspaces.findIndex((w) => w.id === a.id);
      const ws = doc.workspaces[i];
      if (!ws) return doc;
      const copy = cloneSubtree(doc, ws.rootId, newId);
      const dup: Workspace = { id: newId(), name: `${ws.name} のコピー`, rootId: copy.id };
      const workspaces = [...doc.workspaces];
      workspaces.splice(i + 1, 0, dup);
      return showing({ ...copy.doc, workspaces }, dup.id);
    }
    case 'ws/send': {
      const ws = doc.workspaces.find((w) => w.id === a.id);
      if (!ws || isRoot(doc, a.node) || workspaceOf(doc, a.node) === a.id) return doc;
      return relocate(doc, a.node, { kind: 'append', parent: ws.rootId }, newId);
    }
    default:
      return doc;
  }
};

/** アクションを当てた新しい木を返す。当てられないアクションは木をそのまま返す。 */
export const reduce = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => reduceTree(doc, a, newId);

/** undo の積み方。見るだけの操作（手前に出す、タブを選ぶ、デスクトップを替える、ペインの URL）は戻す対象にしない。 */
export const UNDOABLE = (a: LayoutAction): boolean => !['raise', 'activeTab', 'ws/switch', 'intent', 'undo', 'redo'].includes(a.type);

/** undo で前の木に戻すとき、今も残っている葉の Intent と、今見ているデスクトップは今のものを使う。ペインが前の URL へ戻らないようにするため。 */
export const restore = (past: LayoutDoc, now: LayoutDoc): LayoutDoc => {
  const nodes = { ...past.nodes };
  for (const [id, n] of Object.entries(now.nodes)) {
    const p = nodes[id];
    if (n.kind === 'leaf' && p?.kind === 'leaf' && p.app === n.app) nodes[id] = { ...p, intent: n.intent };
  }
  const windows = past.windows.map((w, i) => {
    const cur = now.windows[i]?.workspace;
    return cur && past.workspaces.some((s) => s.id === cur) ? { ...w, workspace: cur } : w;
  });
  return { ...past, nodes, windows: windows.map((w, i) => ({ ...w, bounds: now.windows[i]?.bounds ?? w.bounds })) };
};

/** 木に含まれる、ある種類のアプリの葉。 */
export const leavesOf = (doc: LayoutDoc, app?: string): string[] => Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && (!app || n.app === app) ? [n.id] : []));

export const activeWorkspace = (doc: LayoutDoc): Workspace => doc.workspaces.find((w) => w.id === doc.windows[0]?.workspace) ?? (doc.workspaces[0] as Workspace);

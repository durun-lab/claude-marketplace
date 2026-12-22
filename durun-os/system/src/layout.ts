// レイアウトの木。権威はメインに置き、画面は写しを描く。素の TS で書き、Electron にも DOM にも依存しない。
import type { Intent, Rect } from '@durun-os/sdk';
import { alignRects, fitRects } from './arrange.ts';
import { cascadeRect, clampRect, MAX_COLS, MIN_RATIO, opsOf } from './containers.ts';
import { cleanShelf, contextLeaves, shelfProblem, shelve, unshelve, withCurrentIntents } from './shelf.ts';
import { raisedOrder } from './taskbar.ts';
import { cloneSubtree, closeNode, containerOf, detach, dropSubtree, isRoot, type NewId, parentOf, place, relocate, showsConversation, subtreeIds, workspaceOf } from './tree.ts';
import { type ContainerNode, type FreeProps, type LayoutAction, type LayoutDoc, type LayoutNode, type OuterWindow, type Place, type SplitProps, type TabsProps, type Workspace } from './types.ts';

export { outerOf, parentOf, workspaceOf, within } from './tree.ts';
export { PANE_EDGE, paneZoneAt } from './arrange.ts';
export { contextLeaves, shelvedIds } from './shelf.ts';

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
    desk2: box('desk2', 'free', []),
  },
});

type DocV1 = { version: 1; windows: { rootId: string; bounds: Rect }[]; nodes: Record<string, LayoutNode> };

/** 根が自由配置でないデスクトップは、元の根を最大化した枠 1 つに包む */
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
  if (d?.version === 2) return d.nodes ? cleanShelf(freeRoots(d)) : d;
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
  if (d.outer !== undefined && !Array.isArray(d.outer)) return '外の窓の形が違う';
  const rootIds = [...d.workspaces.map((w) => w.rootId), ...(d.outer ?? []).map((w) => w.rootId)];
  const roots = new Set(rootIds);
  if (roots.size !== rootIds.length) return '根を共有するデスクトップか外の窓がある';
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
  return shelfProblem(d);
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
  const rects = { ...props.rects };
  if (a.how === 'cascade') shown.forEach((c, i) => (rects[c] = cascadeRect(i)));
  else Object.assign(rects, alignRects(shown, props.rects, a.area));
  return put(doc, { ...p, props: { ...props, rects, maximized: undefined } });
};

/** 枠の矩形をまとめて替える。辺を共有する枠を一緒に動かすときに使う。 */
const setRects = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'rects' }>): LayoutDoc => {
  const p = containerOf(doc, a.parent, 'free');
  if (!p) return doc;
  const props = p.props as FreeProps;
  const rects = { ...props.rects };
  for (const [id, r] of Object.entries(a.rects)) if (p.children.includes(id)) rects[id] = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  return put(doc, { ...p, props: { ...props, rects, maximized: undefined } });
};

/** デスクトップの大きさが変わったら、整列した枠をその大きさへ伸ばし、今の大きさを覚える。 */
const fit = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'fit' }>): LayoutDoc => {
  const p = containerOf(doc, a.parent, 'free');
  if (!p || a.area.width < 1 || a.area.height < 1) return doc;
  const props = p.props as FreeProps;
  const from = props.area;
  if (from && from.width === a.area.width && from.height === a.area.height) return doc;
  const shown = props.order.filter((c) => !props.minimized?.includes(c));
  const rects = from ? { ...props.rects, ...fitRects(props.rects, shown, from, a.area) } : props.rects;
  return put(doc, { ...p, props: { ...props, rects, area: { width: a.area.width, height: a.area.height } } });
};

/** node を今の場所から外し、中の窓 1 つだけを最大化した自由配置に入れて、外の窓の根にする。 */
const openOuter = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'outer/open' }>, newId: NewId): LayoutDoc => {
  if (!doc.nodes[a.node] || isRoot(doc, a.node) || doc.outer?.some((o) => o.id === a.id)) return doc;
  const rootId = newId();
  const props: FreeProps = { rects: { [a.node]: { x: 0, y: 0, width: a.bounds.width, height: a.bounds.height } }, order: [a.node], maximized: a.node };
  const w: OuterWindow = { id: a.id, rootId, bounds: a.bounds };
  return { ...put(detach(doc, a.node), box(rootId, 'free', [a.node], props)), outer: [...(doc.outer ?? []), w] };
};

/** 見出しの掴める幅と高さ。戻した窓の見出しがデスクトップの中に残るよう寄せるときに使う。 */
const REJOIN_GRAB = { width: 120, height: 28 };

/** 外の窓の 1 組のタイルを、ホストの窓の今のデスクトップへ浮かせて戻す。位置は外の窓の今の位置を、ホストの窓から見た座標にしたもの。 */
const rejoinOuter = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'outer/rejoin' }>, newId: NewId): LayoutDoc => {
  const w = doc.outer?.find((o) => o.id === a.id);
  const tileId = containerOf(doc, w?.rootId ?? '', 'free')?.children[0];
  const desk = containerOf(doc, activeWorkspace(doc).rootId, 'free');
  if (!w || !tileId || !desk) return doc;
  const host = doc.windows[0]?.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
  let rect = a.rect ?? { x: w.bounds.x - host.x, y: w.bounds.y - host.y, width: w.bounds.width, height: w.bounds.height };
  const area = (desk.props as FreeProps).area;
  if (area) {
    const width = Math.min(rect.width, area.width);
    const height = Math.min(rect.height, area.height);
    rect = { width, height, x: Math.min(Math.max(0, rect.x), Math.max(0, area.width - REJOIN_GRAB.width)), y: Math.min(Math.max(0, rect.y), Math.max(0, area.height - REJOIN_GRAB.height)) };
  }
  return relocate(doc, tileId, { kind: 'float', parent: desk.id, rect }, newId);
};

/** 中身が無くなった外の窓を閉じる。中の窓は 1 つだけで、いつも最大化しておく。 */
const tidyOuter = (doc: LayoutDoc): LayoutDoc => {
  if (!doc.outer?.length) return doc;
  let next = doc;
  for (const w of doc.outer) {
    const root = containerOf(next, w.rootId, 'free');
    if (!root?.children.length) {
      next = { ...dropSubtree(next, w.rootId), outer: next.outer?.filter((o) => o.id !== w.id) };
      continue;
    }
    const props = root.props as FreeProps;
    const only = root.children[0] as string;
    if (props.maximized !== only || props.minimized?.length) next = put(next, { ...root, props: { ...props, maximized: only, minimized: undefined } });
  }
  return next;
};

/** しまった配置を戻す。戻すものが何も無ければ、渡された Intent を左から並べて開く。 */
const reopenContext = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'context/reopen' }>, newId: NewId): LayoutDoc => {
  if (doc.shelf?.[a.id]) return unshelve(doc, a.id, newId);
  if (contextLeaves(doc, a.id).length) return doc;
  let next = doc;
  let last: string | undefined;
  for (const intent of a.intents) {
    const id = newId();
    const to: Place = last ? { kind: 'dock', target: last, zone: 'right' } : { kind: 'float', parent: activeWorkspace(doc).rootId, rect: INTENT_RECT };
    next = place(put(next, leaf(id, intent.type, intent)), id, to, newId);
    last = id;
  }
  return next;
};

const openIntent = (doc: LayoutDoc, a: Extract<LayoutAction, { type: 'openIntent' }>, newId: NewId): LayoutDoc => {
  const id = newId();
  const to = intentPlace(doc, a.intent, a.near, a.by);
  const next = place(put(doc, { ...leaf(id, a.intent.type, a.intent), ...(a.by ? { by: a.by } : {}) }), id, to, newId);
  if (!parentOf(next, id)) return doc;
  return a.behind && to.kind === 'float' ? updateFree(next, to.parent, id, (p) => ({ ...p, order: [id, ...p.order.filter((c) => c !== id)] })) : next;
};

const reduceTree = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => {
  switch (a.type) {
    case 'move':
      return updateFree(doc, a.parent, a.child, (p) => ({ ...p, rects: { ...p.rects, [a.child]: clampRect(a.rect) }, maximized: p.maximized === a.child ? undefined : p.maximized }));
    case 'raise':
      return updateFree(doc, a.parent, a.child, (p) => {
        const order = raisedOrder(doc, p, a.child, a.group);
        if (!p.minimized?.includes(a.child) && order.every((c, i) => c === p.order[i])) return undefined;
        return { ...p, order, minimized: p.minimized?.filter((c) => c !== a.child) };
      });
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
    case 'openIntent':
      return openIntent(doc, a, newId);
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
      // 人間がアプリを選び直した葉なので、開いた会話の印は残さない。
      return n?.kind === 'leaf' ? put(doc, leaf(n.id, a.app, a.intent)) : doc;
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
    case 'batch':
      return a.actions.reduce((d, x) => reduceTree(d, x, newId), doc);
    case 'rects':
      return setRects(doc, a);
    case 'tile':
      return tile(doc, a);
    case 'fit':
      return fit(doc, a);
    case 'outer/open':
      return openOuter(doc, a, newId);
    case 'outer/close': {
      const w = doc.outer?.find((o) => o.id === a.id);
      return w ? { ...dropSubtree(doc, w.rootId), outer: doc.outer?.filter((o) => o.id !== a.id) } : doc;
    }
    case 'context/close':
      return shelve(doc, a.id);
    case 'context/reopen':
      return reopenContext(doc, a, newId);
    case 'outer/rejoin':
      return rejoinOuter(doc, a, newId);
    case 'outer/bounds':
      return doc.outer?.some((o) => o.id === a.id) ? { ...doc, outer: doc.outer.map((o) => (o.id === a.id ? { ...o, bounds: a.bounds } : o)) } : doc;
    default:
      return reduceWorkspace(doc, a, newId);
  }
};

const reduceWorkspace = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => {
  const showing = (d: LayoutDoc, id: string): LayoutDoc => ({ ...d, windows: d.windows.map((w, i) => (i === 0 ? { ...w, workspace: id } : w)) });
  switch (a.type) {
    case 'ws/add': {
      // 新しいデスクトップは空の自由配置。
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
export const reduce = (doc: LayoutDoc, a: LayoutAction, newId: NewId): LayoutDoc => {
  const next = reduceTree(doc, a, newId);
  return next === doc ? doc : tidyOuter(next);
};

/** undo の積み方。見るだけの操作（手前に出す、タブを選ぶ、デスクトップを替える、ペインの URL）と、窓の大きさや位置に合わせる操作は戻す対象にしない。 */
export const UNDOABLE = (a: LayoutAction): boolean => !['raise', 'activeTab', 'ws/switch', 'intent', 'fit', 'outer/bounds', 'undo', 'redo'].includes(a.type);

/** いくつかの根の下にある葉。画面ごとに、自分が描く葉だけを生かすために使う。 */
export const leavesUnder = (doc: LayoutDoc, roots: string[]): string[] => roots.flatMap((r) => subtreeIds(doc, r)).filter((id) => doc.nodes[id]?.kind === 'leaf');

/** undo で前の木に戻すとき、今も残っている葉の Intent と、今見ているデスクトップは今のものを使う。ペインが前の URL へ戻らないようにするため。 */
export const restore = (past: LayoutDoc, now: LayoutDoc): LayoutDoc => {
  const windows = past.windows.map((w, i) => {
    const cur = now.windows[i]?.workspace;
    return cur && past.workspaces.some((s) => s.id === cur) ? { ...w, workspace: cur } : w;
  });
  // 外の窓は、今も開いているものは今の位置のまま。
  const outer = past.outer?.map((o) => ({ ...o, bounds: now.outer?.find((n) => n.id === o.id)?.bounds ?? o.bounds }));
  return { ...withCurrentIntents(past, now), outer, windows: windows.map((w, i) => ({ ...w, bounds: now.windows[i]?.bounds ?? w.bounds })) };
};

/** 両方の木にあって、アプリの替わった葉。保存値の形はアプリごとに違うので、前のアプリの分を捨てる相手を選ぶのに使う。 */
export const replacedLeaves = (before: LayoutDoc, after: LayoutDoc): string[] =>
  Object.values(after.nodes).flatMap((n) => {
    const old = before.nodes[n.id];
    return n.kind === 'leaf' && old?.kind === 'leaf' && old.app !== n.app ? [n.id] : [];
  });

/** 木に含まれる、ある種類のアプリの葉。 */
export const leavesOf = (doc: LayoutDoc, app?: string): string[] => Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && (!app || n.app === app) ? [n.id] : []));

export const activeWorkspace = (doc: LayoutDoc): Workspace => doc.workspaces.find((w) => w.id === doc.windows[0]?.workspace) ?? (doc.workspaces[0] as Workspace);

/** 隣が見つからないとき、今のデスクトップに浮かせる矩形。 */
const INTENT_RECT: Rect = { x: 48, y: 48, width: 640, height: 480 };

/**
 * Intent で開く葉の置き場所。near の葉があればその右に、無ければ同じコンテキストの葉の右に置く。
 * 同じコンテキストの葉は、Intent を出した会話（by）を出している葉を先に、続けてほかの葉から探す。
 * どちらも見えている手前の葉を先に、続けて今のデスクトップと外の窓の葉から探す。見えないデスクトップには開かない。
 * どれも無ければ、今のデスクトップに浮かせる。
 */
export const intentPlace = (doc: LayoutDoc, intent: Intent, near?: string, by?: string): Place => {
  const beside = (target: string): Place => ({ kind: 'dock', target, zone: 'right' });
  if (near && doc.nodes[near]?.kind === 'leaf') return beside(near);
  const ws = activeWorkspace(doc);
  if (intent.context) {
    const visible = [...frontLeaves(doc), ...leavesUnder(doc, [ws.rootId, ...(doc.outer ?? []).map((o) => o.rootId)])];
    const same = visible.filter((id) => {
      const n = doc.nodes[id];
      return n?.kind === 'leaf' && n.intent.context === intent.context;
    });
    const mine = by === undefined ? undefined : same.find((id) => showsConversation(doc.nodes[id], by));
    if (mine ?? same[0]) return beside((mine ?? same[0]) as string);
  }
  return { kind: 'float', parent: ws.rootId, rect: INTENT_RECT };
};

/**
 * 画面に出ている葉を、手前にあるものから並べる（VS Code の「フォーカスのあるエディタ」に当たる葉を先頭に置く）。
 * free は重なり順の手前から（最大化があればそれだけ、最小化は除く）、tabs は選んでいるタブだけ、split と grid は並びの順。
 * いまのデスクトップを先に、続けて外へ出した窓。OS がどの窓にフォーカスを置いているかは木から分からないので、外の窓は後ろに回す。
 */
export const frontLeaves = (doc: LayoutDoc): string[] => {
  const walk = (id: string): string[] => {
    const n = doc.nodes[id];
    if (!n) return [];
    if (n.kind === 'leaf') return [id];
    if (n.layout === 'tabs') return walk((n.props as TabsProps).active);
    if (n.layout !== 'free') return n.children.flatMap(walk);
    const p = n.props as FreeProps;
    if (p.maximized && n.children.includes(p.maximized)) return walk(p.maximized);
    return [...p.order]
      .reverse()
      .filter((c) => n.children.includes(c) && !p.minimized?.includes(c))
      .flatMap(walk);
  };
  return [activeWorkspace(doc).rootId, ...(doc.outer ?? []).map((o) => o.rootId)].flatMap(walk);
};

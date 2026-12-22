// 木の組み替えの部品。外す、置く、包む、畳む。どれも新しい木を返し、元の木は変えない。
import { type InsertOpts, opsOf } from './containers.ts';
import { type ContainerLayout, type ContainerNode, EMPTY_APP, type LayoutDoc, type LayoutNode, type Place, type SplitProps } from './types.ts';

export type NewId = () => string;

export const parentOf = (doc: LayoutDoc, id: string): ContainerNode | undefined =>
  Object.values(doc.nodes).find((n): n is ContainerNode => n.kind === 'container' && n.children.includes(id));

export const containerOf = (doc: LayoutDoc, id: string, layout?: ContainerLayout): ContainerNode | undefined => {
  const n = doc.nodes[id];
  return n?.kind === 'container' && (!layout || n.layout === layout) ? n : undefined;
};

/** デスクトップの根か、外へ出した窓の根。 */
export const isRoot = (doc: LayoutDoc, id: string): boolean => doc.workspaces.some((w) => w.rootId === id) || !!doc.outer?.some((w) => w.rootId === id);

/** id を含む外の窓。 */
export const outerOf = (doc: LayoutDoc, id: string): string | undefined => {
  let cur = id;
  for (let p = parentOf(doc, cur); p; p = parentOf(doc, cur)) cur = p.id;
  return doc.outer?.find((w) => w.rootId === cur)?.id;
};

/** id が anc か、その子孫か。 */
export const within = (doc: LayoutDoc, id: string, anc: string): boolean => {
  for (let cur: string | undefined = id; cur; cur = parentOf(doc, cur)?.id) if (cur === anc) return true;
  return false;
};

/** id を根に持つデスクトップ。 */
export const workspaceOf = (doc: LayoutDoc, id: string): string | undefined => {
  let cur = id;
  for (let p = parentOf(doc, cur); p; p = parentOf(doc, cur)) cur = p.id;
  return doc.workspaces.find((w) => w.rootId === cur)?.id;
};

const put = (doc: LayoutDoc, ...nodes: LayoutNode[]): LayoutDoc => {
  const next = { ...doc.nodes };
  for (const n of nodes) next[n.id] = n;
  return { ...doc, nodes: next };
};

export const subtreeIds = (doc: LayoutDoc, id: string): string[] => {
  const n = doc.nodes[id];
  return [id, ...(n?.kind === 'container' ? n.children.flatMap((c) => subtreeIds(doc, c)) : [])];
};

export const dropSubtree = (doc: LayoutDoc, id: string): LayoutDoc => {
  const nodes = { ...doc.nodes };
  for (const k of subtreeIds(doc, id)) delete nodes[k];
  return { ...doc, nodes };
};

/** from を指している親かデスクトップの根を、to に付け替える。 */
const replaceRef = (doc: LayoutDoc, from: string, to: string): LayoutDoc => {
  const p = parentOf(doc, from);
  if (!p) return { ...doc, workspaces: doc.workspaces.map((w) => (w.rootId === from ? { ...w, rootId: to } : w)), outer: doc.outer?.map((w) => (w.rootId === from ? { ...w, rootId: to } : w)) };
  return put(doc, { ...p, children: p.children.map((c) => (c === from ? to : c)), props: opsOf(p.layout).replace(p.props, from, to) });
};

/**
 * 子が減った枝を整える。split・tabs・grid は子が 1 つになったら、その子で置き換える（i3 と同じ）。
 * 子が 0 になった枝は消す。デスクトップの根は空でも残す。
 */
const tidy = (doc: LayoutDoc, id: string): LayoutDoc => {
  const n = containerOf(doc, id);
  if (!n || isRoot(doc, id)) return doc;
  if (n.children.length === 0) return removeChild(doc, id, true);
  if (n.children.length === 1 && n.layout !== 'free') {
    const next = replaceRef(doc, id, n.children[0] as string);
    const nodes = { ...next.nodes };
    delete nodes[id];
    return { ...next, nodes };
  }
  return doc;
};

/** 親から child を外す。drop なら子の部分木も消す。 */
const removeChild = (doc: LayoutDoc, child: string, drop: boolean): LayoutDoc => {
  const p = parentOf(doc, child);
  if (!p) return doc;
  const children = p.children.filter((c) => c !== child);
  let next = put(doc, { ...p, children, props: opsOf(p.layout).remove(p.props, p.children, child) });
  if (drop) next = dropSubtree(next, child);
  return tidy(next, p.id);
};

export const detach = (doc: LayoutDoc, id: string): LayoutDoc => removeChild(doc, id, false);
export const closeNode = (doc: LayoutDoc, id: string): LayoutDoc => (isRoot(doc, id) ? doc : removeChild(doc, id, true));

const insertChild = (doc: LayoutDoc, parent: ContainerNode, child: string, index: number, opts?: InsertOpts): LayoutDoc => {
  const children = [...parent.children];
  children.splice(index, 0, child);
  return put(doc, { ...parent, children, props: opsOf(parent.layout).insert(parent.props, children, child, index, opts) });
};

/** target を新しい枝で包み、node を前か後ろに並べる。 */
const wrap = (doc: LayoutDoc, target: string, node: string, layout: ContainerLayout, dir: SplitProps['dir'], after: boolean, newId: NewId): LayoutDoc => {
  const id = newId();
  const children = after ? [target, node] : [node, target];
  const props = layout === 'split' ? { dir, ratios: [0.5, 0.5] } : opsOf(layout).init(children);
  const tabsProps = layout === 'tabs' ? { active: node } : props;
  const next = replaceRef(doc, target, id);
  return put(next, { id, kind: 'container', layout, props: tabsProps, children });
};

/** 外れている node を、to の位置に置く。 */
export const place = (doc: LayoutDoc, node: string, to: Place, newId: NewId): LayoutDoc => {
  if (to.kind === 'float' || to.kind === 'append') {
    const p = containerOf(doc, to.parent);
    if (!p) return doc;
    return insertChild(doc, p, node, p.children.length, to.kind === 'float' ? { rect: to.rect } : undefined);
  }
  const { target, zone } = to;
  if (!doc.nodes[target]) return doc;
  const t = doc.nodes[target] as LayoutNode;
  const p = parentOf(doc, target);
  if (zone === 'center') {
    // 空きの葉の真ん中に置いたら、空きと入れ替える。
    if (t.kind === 'leaf' && t.app === EMPTY_APP) {
      const next = replaceRef(doc, target, node);
      const nodes = { ...next.nodes };
      delete nodes[target];
      return { ...next, nodes };
    }
    if (t.kind === 'container' && t.layout === 'tabs') return insertChild(doc, t, node, t.children.length);
    if (p?.layout === 'tabs') return insertChild(doc, p, node, p.children.indexOf(target) + 1);
    if (t.kind === 'container' && t.layout === 'grid') return insertChild(doc, t, node, t.children.length);
    return wrap(doc, target, node, 'tabs', 'row', true, newId);
  }
  const dir = zone === 'left' || zone === 'right' ? 'row' : 'column';
  const after = zone === 'right' || zone === 'bottom';
  const i = p ? p.children.indexOf(target) + (after ? 1 : 0) : 0;
  if (p?.layout === 'grid') return insertChild(doc, p, node, i);
  if (p?.layout === 'split' && (p.props as SplitProps).dir === dir) return insertChild(doc, p, node, i, { near: target });
  return wrap(doc, target, node, 'split', dir, after, newId);
};

/** node を今の場所から外して、to に置き直す。置く先が node の中なら何もしない。 */
export const relocate = (doc: LayoutDoc, node: string, to: Place, newId: NewId): LayoutDoc => {
  const anchor = to.kind === 'dock' ? to.target : to.parent;
  if (!doc.nodes[node] || isRoot(doc, node) || within(doc, anchor, node)) return doc;
  const detached = detach(doc, node);
  if (detached.nodes[anchor]) return place(detached, node, to, newId);
  // 置く先が node の親で、外したら子が 1 つになって畳まれたときは、残った子を置く先にする。
  const survivor = containerOf(doc, anchor)?.children.find((c) => c !== node);
  if (to.kind !== 'dock' || !survivor || !detached.nodes[survivor]) return doc;
  return place(detached, node, { ...to, target: survivor }, newId);
};

/** 部分木を新しい id で写す。デスクトップの複製に使う。 */
export const cloneSubtree = (doc: LayoutDoc, id: string, newId: NewId): { doc: LayoutDoc; id: string } => {
  const map = new Map(subtreeIds(doc, id).map((k) => [k, newId()]));
  const swap = (k: string): string => map.get(k) ?? k;
  const nodes = { ...doc.nodes };
  for (const [from, to] of map) {
    const n = doc.nodes[from] as LayoutNode;
    // 写しは人間が作った葉なので、開いた会話の印（by）は写さない。
    if (n.kind === 'leaf') nodes[to] = { id: to, kind: 'leaf', app: n.app, intent: n.intent };
    else {
      let props = n.props;
      for (const c of n.children) props = opsOf(n.layout).replace(props, c, swap(c));
      nodes[to] = { ...n, id: to, children: n.children.map(swap), props, memo: undefined };
    }
  }
  return { doc: { ...doc, nodes }, id: swap(id) };
};

/** 会話を開くアプリ。会話の葉が 1 つも無いときに、通知から開く先でもある。 */
export const CONVERSATION_APP = 'session-chat';

/** その会話を出している葉か。「差分」のように、別のアプリも会話の id を Intent の target に持つので、アプリまで照らす。 */
export const showsConversation = (n: LayoutNode | undefined, id: string): boolean => n?.kind === 'leaf' && n.app === CONVERSATION_APP && n.intent.target === id;

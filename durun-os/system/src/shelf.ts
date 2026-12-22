// 閉じたコンテキストの窓の配置。葉を木から外してしまい、開き直したら元の場所へ戻す。
// 部分木を 1 つずつ外した順に記録し、逆の順に戻すので、間に何も変わっていなければ同じ木に戻る。
import type { ContextId, Rect } from '@durun-os/sdk';
import { fitRects } from './arrange.ts';
import { opsOf } from './containers.ts';
import { detach, type NewId, isRoot, outerOf, parentOf, place, subtreeIds, workspaceOf } from './tree.ts';
import type { ContainerNode, FreeProps, LayoutDoc, LayoutNode, ShelvedPart, SplitProps, TabsProps } from './types.ts';

const put = (doc: LayoutDoc, ...nodes: LayoutNode[]): LayoutDoc => ({ ...doc, nodes: { ...doc.nodes, ...Object.fromEntries(nodes.map((n) => [n.id, n])) } });

const leavesIn = (doc: LayoutDoc, id: string): LayoutNode[] => subtreeIds(doc, id).flatMap((k) => (doc.nodes[k]?.kind === 'leaf' ? [doc.nodes[k] as LayoutNode] : []));

export const contextLeaves = (doc: LayoutDoc, id: ContextId): string[] => Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && n.intent.context === id ? [n.id] : []));

const partsOf = (doc: LayoutDoc): ShelvedPart[] => Object.values(doc.shelf ?? {}).flat();

/** しまった配置にある節の id。葉の保存値を捨てないために使う。 */
export const shelvedIds = (doc: LayoutDoc): string[] => partsOf(doc).flatMap((p) => Object.keys(p.nodes));

/** 中の葉が全部そのコンテキストのものである、いちばん大きい部分木。自由配置は手前の枠から並べ、戻したときに重なり順が揃うようにする。 */
const wholeSubtrees = (doc: LayoutDoc, id: string, context: ContextId): string[] => {
  const n = doc.nodes[id];
  if (!n) return [];
  const leaves = leavesIn(doc, id);
  if (!isRoot(doc, id) && leaves.length && leaves.every((l) => l.kind === 'leaf' && l.intent.context === context)) return [id];
  if (n.kind === 'leaf') return [];
  const children = n.layout === 'free' ? [...(n.props as FreeProps).order].reverse() : n.children;
  return children.flatMap((c) => wholeSubtrees(doc, c, context));
};

/** id を載せている、根のすぐ下の枠の矩形。 */
const frameRect = (doc: LayoutDoc, id: string): Rect => {
  let cur = id;
  let p = parentOf(doc, cur);
  while (p && !isRoot(doc, p.id)) {
    cur = p.id;
    p = parentOf(doc, cur);
  }
  return (p?.props as FreeProps).rects[cur] as Rect;
};

/** 自由配置の親は、外す前の矩形も残す。閉じている間に画面の大きさが変わったとき、整列していた枠として伸ばすため。 */
const parentAsBefore = (before: LayoutDoc, parent: ContainerNode): ContainerNode => {
  const was = before.nodes[parent.id];
  if (parent.layout !== 'free' || was?.kind !== 'container' || was.layout !== 'free') return parent;
  const props = parent.props as FreeProps;
  return { ...parent, props: { ...props, maximized: (was.props as FreeProps).maximized, rects: { ...(was.props as FreeProps).rects, ...props.rects } } };
};

/** コンテキストの葉を木から外してしまう。葉が無ければ木を変えない。 */
export const shelve = (doc: LayoutDoc, context: ContextId): LayoutDoc => {
  const roots = [...doc.workspaces.map((w) => w.rootId), ...(doc.outer ?? []).map((o) => o.rootId)];
  const targets = roots.flatMap((r) => wholeSubtrees(doc, r, context));
  if (!targets.length) return doc;
  let next = doc;
  const parts: ShelvedPart[] = [];
  for (const root of targets) {
    const parent = parentOf(next, root);
    if (!parent) continue;
    const ids = subtreeIds(next, root);
    const outer = next.outer?.find((o) => o.id === outerOf(next, root));
    const workspace = workspaceOf(next, root);
    parts.push({
      root,
      nodes: Object.fromEntries(ids.map((k) => [k, next.nodes[k] as LayoutNode])),
      parent: parentAsBefore(doc, parent),
      home: { ...(workspace ? { workspace } : {}), ...(outer ? { outer } : {}) },
      frame: frameRect(next, root),
    });
    const rest = detach(next, root);
    next = { ...rest, nodes: Object.fromEntries(Object.entries(rest.nodes).filter(([k]) => !ids.includes(k))) };
  }
  return { ...next, shelf: { ...doc.shelf, [context]: [...(doc.shelf?.[context] ?? []), ...parts] } };
};

const atHome = (doc: LayoutDoc, id: string, { home }: ShelvedPart): boolean => (home.outer ? outerOf(doc, id) === home.outer.id : workspaceOf(doc, id) === home.workspace);

/** 自由配置へ戻す。しまった後に画面の大きさが変わっていたら、ほかの枠と同じ式で合わせる。 */
const intoFree = (doc: LayoutDoc, p: ContainerNode, part: ShelvedPart): LayoutDoc => {
  const was = part.parent.props as FreeProps;
  const now = p.props as FreeProps;
  const minimized = was.minimized?.includes(part.root) === true;
  const shown = Object.keys(was.rects).filter((c) => !was.minimized?.includes(c));
  const fitted = was.area && now.area && !minimized ? fitRects(was.rects, shown, was.area, now.area)[part.root] : undefined;
  const props: FreeProps = {
    ...now,
    rects: { ...now.rects, [part.root]: fitted ?? (was.rects[part.root] as Rect) },
    order: [...now.order, part.root],
    ...(minimized ? { minimized: [...(now.minimized ?? []), part.root] } : {}),
    ...(was.maximized === part.root ? { maximized: part.root } : {}),
  };
  return put(doc, { ...p, children: [...p.children, part.root], props });
};

/** 元の並びで隣にいた子を目印に、入れる位置を決める。 */
const indexIn = (p: ContainerNode, part: ShelvedPart): number => {
  const was = part.parent.children;
  const at = was.indexOf(part.root);
  const before = was.slice(0, at).findLast((c) => p.children.includes(c));
  if (before) return p.children.indexOf(before) + 1;
  const after = was.slice(at + 1).find((c) => p.children.includes(c));
  return after ? p.children.indexOf(after) : p.children.length;
};

/** 残っている親の、元の並びの位置へ戻す。比率と選んでいたタブも戻す。 */
const intoTiles = (doc: LayoutDoc, p: ContainerNode, part: ShelvedPart): LayoutDoc => {
  const index = indexIn(p, part);
  const children = p.children.toSpliced(index, 0, part.root);
  let props = opsOf(p.layout).insert(p.props, children, part.root, index);
  if (p.layout === 'split' && part.parent.layout === 'split') {
    const was = (part.parent.props as SplitProps).ratios[part.parent.children.indexOf(part.root)] as number;
    const now = p.props as SplitProps;
    props = { ...now, ratios: now.ratios.map((r) => r * (1 - was)).toSpliced(index, 0, was) };
  }
  if (p.layout === 'tabs' && (part.parent.props as TabsProps).active !== part.root) props = p.props;
  return put(doc, { ...p, children, props });
};

/** 子が 1 つになって畳まれた親を、残った子を包み直して戻す。 */
const rewrap = (doc: LayoutDoc, sibling: string, part: ShelvedPart): LayoutDoc => {
  const { parent, root } = part;
  let children = parent.children;
  let props = parent.props;
  for (const c of parent.children) {
    if (c === root || c === sibling) continue;
    props = opsOf(parent.layout).remove(props, children, c);
    children = children.filter((k) => k !== c);
  }
  const holder = parentOf(doc, sibling) as ContainerNode;
  const swapped: ContainerNode = { ...holder, children: holder.children.map((c) => (c === sibling ? parent.id : c)), props: opsOf(holder.layout).replace(holder.props, sibling, parent.id) };
  return put(doc, swapped, { ...parent, children, props });
};

/** 閉じた外の窓を、前と同じ位置に開き直して入れる。 */
const reopenOuter = (doc: LayoutDoc, part: ShelvedPart, newId: NewId): LayoutDoc => {
  const w = part.home.outer;
  if (!w) return doc;
  const rootId = doc.nodes[w.rootId] ? newId() : w.rootId;
  const props: FreeProps = { rects: { [part.root]: { x: 0, y: 0, width: w.bounds.width, height: w.bounds.height } }, order: [part.root], maximized: part.root };
  return { ...put(doc, { id: rootId, kind: 'container', layout: 'free', children: [part.root], props }), outer: [...(doc.outer ?? []), { ...w, rootId }] };
};

/** 親か隣の子が残っていればその場所へ、無ければ元のデスクトップに、それも無ければ今のデスクトップに浮かせる。 */
const putBack = (doc: LayoutDoc, part: ShelvedPart, newId: NewId): LayoutDoc => {
  const filled = put(doc, ...Object.values(part.nodes));
  const p = doc.nodes[part.parent.id];
  const outerOpen = doc.outer?.find((o) => o.id === part.home.outer?.id);
  if (p?.kind === 'container' && atHome(doc, p.id, part)) {
    // 外の窓の根は 1 組のタイルだけを持つので、先に戻ったものがあれば隣に並べる。
    if (outerOpen?.rootId === p.id && p.children[0]) return place(filled, part.root, { kind: 'dock', target: p.children[0], zone: 'right' }, newId);
    if (p.layout !== 'free') return intoTiles(filled, p, part);
    if (part.parent.layout === 'free') return intoFree(filled, p, part);
  }
  const sibling = part.parent.layout === 'free' || p ? undefined : part.parent.children.find((c) => c !== part.root && doc.nodes[c] && !isRoot(doc, c) && atHome(doc, c, part));
  if (sibling) return rewrap(filled, sibling, part);
  if (part.home.outer && !outerOpen) return reopenOuter(filled, part, newId);
  const active = doc.windows[0]?.workspace;
  const desk = doc.workspaces.find((w) => w.id === part.home.workspace) ?? doc.workspaces.find((w) => w.id === active) ?? doc.workspaces[0];
  return place(filled, part.root, { kind: 'float', parent: desk?.rootId ?? '', rect: part.frame }, newId);
};

/** しまった配置を木へ戻す。しまっていなければ木を変えない。 */
export const unshelve = (doc: LayoutDoc, context: ContextId, newId: NewId): LayoutDoc => {
  const parts = doc.shelf?.[context];
  if (!parts) return doc;
  const { [context]: _, ...rest } = doc.shelf ?? {};
  const next = parts.reduceRight((d, part) => putBack(d, part, newId), doc);
  return { ...next, shelf: Object.keys(rest).length ? rest : undefined };
};

/** しまった部分木 1 つが読める形か。崩れていれば理由を返す。 */
const partProblem = (doc: LayoutDoc, part: ShelvedPart): string | undefined => {
  if (!part?.nodes?.[part.root] || !part.home || !part.frame) return 'しまった配置の形が違う';
  if (part.parent?.kind !== 'container' || !part.parent.children?.includes(part.root) || !opsOf(part.parent.layout)) return 'しまった配置の親が違う';
  const why = opsOf(part.parent.layout).check(part.parent.props, part.parent.children);
  if (why) return why;
  const seen = new Set<string>();
  const walk = (id: string): string | undefined => {
    const n = part.nodes[id];
    if (!n || n.id !== id || seen.has(id) || doc.nodes[id]) return `しまった配置の ${id} が崩れている`;
    seen.add(id);
    if (n.kind === 'leaf') return n.intent ? undefined : `${id} に Intent が無い`;
    if (!n.children?.length || !opsOf(n.layout)) return `${id} の並べ方が違う`;
    return opsOf(n.layout).check(n.props, n.children) ?? n.children.map(walk).find(Boolean);
  };
  return walk(part.root) ?? (seen.size === Object.keys(part.nodes).length ? undefined : 'しまった配置に余りの節がある');
};

export const shelfProblem = (doc: LayoutDoc): string | undefined => {
  if (doc.shelf === undefined) return undefined;
  try {
    const ids = shelvedIds(doc);
    if (new Set(ids).size !== ids.length) return 'しまった配置どうしで節が重なっている';
    return partsOf(doc).map((p) => partProblem(doc, p)).find(Boolean);
  } catch {
    // 欠けた値で検査そのものが落ちるときも、読めない配置として扱う。
    return 'しまった配置が読めない';
  }
};

/** 読めないしまった配置だけを捨てる。木そのものは使い続け、捨てたコンテキストは会話から開き直させる。 */
export const cleanShelf = (doc: LayoutDoc): LayoutDoc => {
  if (doc.shelf === undefined) return doc;
  const kept: NonNullable<LayoutDoc['shelf']> = {};
  for (const [id, parts] of Object.entries(doc.shelf ?? {})) {
    if (Array.isArray(parts) && !shelfProblem({ ...doc, shelf: { ...kept, [id]: parts } })) kept[id] = parts;
  }
  return { ...doc, shelf: Object.keys(kept).length ? kept : undefined };
};

/** 今の葉の Intent。しまってある葉のものも含む。 */
const currentIntents = (doc: LayoutDoc): Map<string, LayoutNode> => new Map([...Object.values(doc.nodes), ...partsOf(doc).flatMap((p) => Object.values(p.nodes))].map((n) => [n.id, n]));

/** 前の木の葉に、今の Intent を当てる。しまってある葉にも当てる。 */
export const withCurrentIntents = (past: LayoutDoc, now: LayoutDoc): LayoutDoc => {
  const current = currentIntents(now);
  const refresh = (nodes: Record<string, LayoutNode>): Record<string, LayoutNode> =>
    Object.fromEntries(
      Object.entries(nodes).map(([id, p]) => {
        const n = current.get(id);
        return [id, n?.kind === 'leaf' && p.kind === 'leaf' && p.app === n.app ? { ...p, intent: n.intent } : p];
      }),
    );
  const shelf = past.shelf && Object.fromEntries(Object.entries(past.shelf).map(([id, parts]) => [id, parts.map((p) => ({ ...p, nodes: refresh(p.nodes) }))]));
  return { ...past, nodes: refresh(past.nodes), ...(shelf ? { shelf } : {}) };
};

// レイアウトの木。権威はメインに置き、画面は写しを描く。素の TS で書き、Electron にも DOM にも依存しない。
import type { Rect } from '@durun-os/sdk';
import type { FreeProps, LayoutAction, LayoutDoc, LayoutNode, SplitProps } from './types.ts';

const MIN_SIZE = 160;
const MIN_RATIO = 0.1;

export const defaultDoc = (): LayoutDoc => ({
  version: 1,
  windows: [{ rootId: 'desk', bounds: { x: 80, y: 60, width: 1360, height: 860 } }],
  nodes: {
    desk: {
      id: 'desk',
      kind: 'container',
      layout: 'free',
      props: {
        rects: { work: { x: 16, y: 16, width: 960, height: 620 }, notes: { x: 1000, y: 40, width: 320, height: 360 } },
        order: ['work', 'notes'],
      } satisfies FreeProps,
      children: ['work', 'notes'],
    },
    work: { id: 'work', kind: 'container', layout: 'split', props: { dir: 'row', ratios: [0.42, 0.58] } satisfies SplitProps, children: ['chat', 'pane1'] },
    chat: { id: 'chat', kind: 'leaf', app: 'session-chat', intent: { action: 'view', type: 'session' } },
    pane1: { id: 'pane1', kind: 'leaf', app: 'browser', intent: { action: 'view', type: 'url', target: 'https://example.com/' } },
    notes: { id: 'notes', kind: 'leaf', app: 'notes', intent: { action: 'view', type: 'notes' } },
  },
});

/** 親が 1 つ、循環なし、宙に浮いた id なし、props と子の数が合う。どれかが崩れていたら理由を返す。 */
export const validate = (doc: unknown): string | undefined => {
  const d = doc as LayoutDoc;
  if (d?.version !== 1 || !Array.isArray(d.windows) || typeof d.nodes !== 'object' || !d.nodes) return '形が違う';
  const parentOf = new Map<string, string>();
  for (const n of Object.values(d.nodes)) {
    if (n.kind !== 'container') continue;
    for (const c of n.children) {
      if (!d.nodes[c]) return `${n.id} の子 ${c} が無い`;
      if (parentOf.has(c)) return `${c} の親が 2 つある`;
      parentOf.set(c, n.id);
    }
    if (n.layout === 'split' && (n.props as SplitProps).ratios?.length !== n.children.length) return `${n.id} の比率の数が子と合わない`;
    if (n.layout === 'free' && n.children.some((c) => !(n.props as FreeProps).rects?.[c])) return `${n.id} に矩形の無い子がある`;
  }
  const roots = new Set(d.windows.map((w) => w.rootId));
  for (const id of Object.keys(d.nodes)) {
    if (roots.has(id) === parentOf.has(id)) return `${id} は根でも子でもないか、両方`;
    const seen = new Set<string>();
    for (let cur: string | undefined = id; cur; cur = parentOf.get(cur)) {
      if (seen.has(cur)) return `${id} から循環している`;
      seen.add(cur);
    }
  }
  return undefined;
};

const clampRect = (r: Rect): Rect => ({ x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.max(MIN_SIZE, Math.round(r.width)), height: Math.max(MIN_SIZE, Math.round(r.height)) });

const withNode = (doc: LayoutDoc, node: LayoutNode): LayoutDoc => ({ ...doc, nodes: { ...doc.nodes, [node.id]: node } });

const freeOf = (doc: LayoutDoc, id: string): (LayoutNode & { kind: 'container' }) | undefined => {
  const n = doc.nodes[id];
  return n?.kind === 'container' && n.layout === 'free' ? n : undefined;
};

const dropSubtree = (nodes: Record<string, LayoutNode>, id: string): void => {
  const n = nodes[id];
  if (n?.kind === 'container') for (const c of n.children) dropSubtree(nodes, c);
  delete nodes[id];
};

/** アクションを当てた新しい木を返す。当てられないアクションは木をそのまま返す。 */
export const reduce = (doc: LayoutDoc, a: LayoutAction, newId: () => string): LayoutDoc => {
  switch (a.type) {
    case 'move': {
      const p = freeOf(doc, a.parent);
      if (!p?.children.includes(a.child)) return doc;
      const props = p.props as FreeProps;
      return withNode(doc, { ...p, props: { ...props, rects: { ...props.rects, [a.child]: clampRect(a.rect) } } });
    }
    case 'raise': {
      const p = freeOf(doc, a.parent);
      if (!p?.children.includes(a.child)) return doc;
      const props = p.props as FreeProps;
      if (props.order.at(-1) === a.child) return doc;
      return withNode(doc, { ...p, props: { ...props, order: [...props.order.filter((c) => c !== a.child), a.child] } });
    }
    case 'ratios': {
      const p = doc.nodes[a.parent];
      if (p?.kind !== 'container' || p.layout !== 'split' || a.ratios.length !== p.children.length) return doc;
      if (a.ratios.some((r) => r < MIN_RATIO)) return doc;
      const sum = a.ratios.reduce((s, r) => s + r, 0);
      return withNode(doc, { ...p, props: { ...(p.props as SplitProps), ratios: a.ratios.map((r) => r / sum) } });
    }
    case 'open': {
      const p = freeOf(doc, a.parent);
      if (!p) return doc;
      const id = newId();
      const props = p.props as FreeProps;
      const next = withNode(doc, { id, kind: 'leaf', app: a.app, intent: a.intent });
      return withNode(next, { ...p, children: [...p.children, id], props: { rects: { ...props.rects, [id]: clampRect(a.rect) }, order: [...props.order, id] } });
    }
    case 'close': {
      const p = freeOf(doc, a.parent);
      if (!p?.children.includes(a.child)) return doc;
      const props = p.props as FreeProps;
      const { [a.child]: _, ...rects } = props.rects;
      const nodes = { ...doc.nodes };
      dropSubtree(nodes, a.child);
      nodes[p.id] = { ...p, children: p.children.filter((c) => c !== a.child), props: { rects, order: props.order.filter((c) => c !== a.child) } };
      return { ...doc, nodes };
    }
    case 'intent': {
      const n = doc.nodes[a.leaf];
      if (n?.kind !== 'leaf') return doc;
      return withNode(doc, { ...n, intent: a.intent });
    }
  }
};

/** 木に含まれる、ある種類のアプリの葉。 */
export const leavesOf = (doc: LayoutDoc, app: string): string[] => Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && n.app === app ? [n.id] : []));

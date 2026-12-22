// エージェントに見せる窓の様子。木の形は見せず、デスクトップと外へ出した窓ごとに葉を並べる。
import { activeWorkspace, leavesUnder } from './layout.ts';
import type { LayoutDoc } from './types.ts';

export type LeafInfo = { id: string; app: string; target?: string; context?: string; by?: string };
export type WindowsReport = {
  desktops: { id: string; name: string; active: boolean; leaves: LeafInfo[] }[];
  outer: { id: string; leaves: LeafInfo[] }[];
};

const leafInfo = (doc: LayoutDoc, root: string): LeafInfo[] =>
  leavesUnder(doc, [root]).flatMap((id) => {
    const n = doc.nodes[id];
    return n?.kind === 'leaf' ? [{ id, app: n.app, ...(n.intent.target ? { target: n.intent.target } : {}), ...(n.intent.context ? { context: n.intent.context } : {}), ...(n.by ? { by: n.by } : {}) }] : [];
  });

export const describeWindows = (doc: LayoutDoc): WindowsReport => {
  const active = activeWorkspace(doc).id;
  return {
    desktops: doc.workspaces.map((w) => ({ id: w.id, name: w.name, active: w.id === active, leaves: leafInfo(doc, w.rootId) })),
    outer: (doc.outer ?? []).map((o) => ({ id: o.id, leaves: leafInfo(doc, o.rootId) })),
  };
};

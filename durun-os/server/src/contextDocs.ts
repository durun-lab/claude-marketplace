// 資料の整理（題名の変更、隠す、並べ替え）。資料の持ち主はコンテキストで、隠しても行と本文は消さない。
import type { ContextDocChange, ContextId, ContextPatch, ContextRef, ContextRefId } from '@durun-os/sdk/contexts';
import type { ContextStore, RefRow } from './contextStore.ts';

// 題名は窓の見出しとタスクバーに出るので、長さに限りを置く。
export const DOC_TITLE_MAX = 100;

type Options = { store: ContextStore; publish: (id: ContextId, patch: Omit<ContextPatch, 'summary'>) => void; now: () => number };

/** 命令と HTTP の引数は何が来るか分からないので、型を確かめてそろえる。題名は 1 行にする。 */
const parseChange = (args: Record<string, unknown>): ContextDocChange => {
  const { title, hidden, move } = args;
  if (title === undefined && hidden === undefined && move === undefined) throw new Error('title、hidden、move のどれかを渡してください。');
  if (title !== undefined && typeof title !== 'string') throw new Error('title は文字列で渡してください。');
  if (hidden !== undefined && typeof hidden !== 'boolean') throw new Error('hidden は true か false で渡してください。');
  if (move !== undefined && move !== 'up' && move !== 'down') throw new Error('move は up か down で渡してください。');
  const line = title?.replace(/\s+/g, ' ').trim();
  if (line === '') throw new Error('題名は空にできません。');
  if ((line?.length ?? 0) > DOC_TITLE_MAX) throw new Error(`題名は ${DOC_TITLE_MAX} 文字までです。`);
  return { ...(line === undefined ? {} : { title: line }), ...(hidden === undefined ? {} : { hidden }), ...(move === undefined ? {} : { move }) };
};

/** 出ている隣の資料と入れ替えた並び。隠した資料はその場に残す。端なら undefined。 */
const moved = (docs: RefRow[], id: ContextRefId, step: 'up' | 'down'): RefRow[] | undefined => {
  const from = docs.findIndex((d) => d.id === id);
  const by = step === 'up' ? -1 : 1;
  let to = from + by;
  while (docs[to]?.hidden) to += by;
  if (!docs[from] || !docs[to]) return undefined;
  const next = [...docs];
  [next[from], next[to]] = [docs[to] as RefRow, docs[from] as RefRow];
  return next;
};

export const createContextDocs = ({ store, publish, now }: Options) => {
  const docsOf = (context: ContextId): RefRow[] => store.refs(context).filter((r) => r.kind === 'doc');

  /** 変わった行だけを差分に流す。 */
  const emit = (context: ContextId, before: RefRow[]): void => {
    const known = new Map(before.map((r) => [r.id, JSON.stringify(r)]));
    const upsert = docsOf(context).filter((r) => known.get(r.id) !== JSON.stringify(r)).map(({ context: _context, ...ref }) => ref);
    if (upsert.length) publish(context, { refs: { upsert, remove: [] } });
  };

  const updateDoc = (context: ContextId, refId: ContextRefId, args: Record<string, unknown>): ContextRef => {
    const before = docsOf(context);
    const row = before.find((r) => r.id === refId);
    if (!row) throw new Error(`このコンテキストに資料 ${refId} はありません`);
    const { title = row.title, hidden = row.hidden === true, move } = parseChange(args);
    if (title !== row.title || hidden !== (row.hidden === true)) store.setDoc(context, refId, title, hidden, now());
    const order = move ? moved(docsOf(context), refId, move) : undefined;
    if (order) store.setOrder(context, order.map((d) => d.id), now());
    emit(context, before);
    const { context: _context, ...ref } = docsOf(context).find((r) => r.id === refId) as RefRow;
    return ref;
  };

  return { updateDoc };
};

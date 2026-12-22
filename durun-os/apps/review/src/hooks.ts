// 画面が読むもの。差分は資源として配られないので、会話が働き終えたときと「再読み込み」で読み直す。
import type { BranchList, ChangeSet, ChangesHost, Conversation, ConversationsPatch, DiffTarget, FileDiff, SessionsHost } from '@durun-os/sdk';
import { useEffect, useRef, useState } from 'preact/hooks';

const applyList = (list: Conversation[], p: ConversationsPatch): Conversation[] => {
  const next = new Map(p.upsert.map((c) => [c.id, c]));
  const kept = list.filter((c) => !p.remove.includes(c.id)).map((c) => next.get(c.id) ?? c);
  const known = new Set(kept.map((c) => c.id));
  return [...kept, ...p.upsert.filter((c) => !known.has(c.id))];
};

export const useConversations = (sessions: SessionsHost): Conversation[] => {
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => sessions.watch({ snapshot: setList, delta: (p) => setList((l) => applyList(l, p)) }), []);
  return list;
};

/** 会話が働いている間から止まったら数を進める。差分を読み直す合図に使う。 */
export const useSettled = (c: Conversation | undefined): number => {
  const [count, setCount] = useState(0);
  const was = useRef(c?.state);
  useEffect(() => {
    if (was.current === 'working' && c?.state !== 'working') setCount((n) => n + 1);
    was.current = c?.state;
  }, [c?.state]);
  return count;
};

type Loaded<T> = { value?: T; error: string; loading: boolean };
type Read<T> = Loaded<T> & { deps?: unknown[] };

/** 読んでいる間に条件が変わったら、古い答えを捨てる。読み終えるまでは前の値を残し、条件が変わった描画から loading にする。 */
const useLoad = <T>(load: (() => Promise<T>) | undefined, deps: unknown[]): Loaded<T> => {
  const [state, setState] = useState<Read<T>>({ error: '', loading: false });
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    if (!load) return setState({ error: '', loading: false, deps });
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (value) => mine === turn.current && setState({ value, error: '', loading: false, deps }),
      (e: Error) => mine === turn.current && setState({ error: e.message, loading: false, deps }),
    );
  }, deps);
  const { deps: read, ...loaded } = state;
  return { ...loaded, loading: loaded.loading || !read || deps.some((d, i) => d !== read[i]) };
};

/** request は頼みの id。同じ範囲を頼み直されても、作業ツリーは変わっているので読み直す。 */
export const useChangeSet = (changes: ChangesHost, id: string, base: DiffTarget, tick: number, request: string | undefined): Loaded<ChangeSet> =>
  useLoad(id ? () => changes.list(id, base) : undefined, [id, base, tick, request]);

/** active の間だけ読む。tick が進むと読み直す。 */
export const useBranches = (changes: ChangesHost, id: string, active: boolean, tick: number): Loaded<BranchList> => useLoad(active ? () => changes.branches(id) : undefined, [id, active, tick]);

export const useFileDiff = (changes: ChangesHost, id: string, base: DiffTarget, path: string | undefined, set: ChangeSet | undefined): Loaded<FileDiff> => {
  const known = path !== undefined && set?.files.some((f) => f.path === path);
  return useLoad(known ? () => changes.file(id, base, path) : undefined, [id, base, path, known, set]);
};

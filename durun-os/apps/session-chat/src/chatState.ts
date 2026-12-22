// 葉の保存値。作業フォルダと、会話ごとの書きかけを持つ。画面を休ませても、葉を閉じて戻しても残る。
import type { Attachment } from '@durun-os/sdk';

/** 添付の中身は大きいので保存せず、名前だけを残して、付け直しを促す。 */
export type SavedDraft = { text: string; files?: string[] };

/** cwd は新しい会話の作業フォルダ。live は、引き継ぐ前からこの葉が出していた会話。drafts は会話の id ごとの書きかけ。replies は返答の出し方で、無ければ整形。 */
export type ChatState = { cwd: string; live?: string; drafts?: Record<string, SavedDraft>; replies?: 'rendered' | 'source' };

export const STATE_VERSION = 5;

const isDraft = (v: unknown): v is SavedDraft => {
  const { text, files } = (v ?? {}) as { text?: unknown; files?: unknown };
  return typeof text === 'string' && (files === undefined || (Array.isArray(files) && files.every((f) => typeof f === 'string')));
};
const draftsIn = (v: unknown): Record<string, SavedDraft> => Object.fromEntries(Object.entries(v ?? {}).filter((e): e is [string, SavedDraft] => isDraft(e[1])));

/** 版 1 は保存値を持たず、版 2 は cwd だけ、版 3 は cwd と live、版 4 は drafts も持つ。形が違えば捨てて、初期状態で開く。 */
export const migrateState = (old: unknown, from: number): ChatState | undefined => {
  if (![2, 3, 4].includes(from)) return undefined;
  const { cwd, live, drafts } = (old ?? {}) as { cwd?: unknown; live?: unknown; drafts?: unknown };
  if (typeof cwd !== 'string') return undefined;
  return { cwd, ...(typeof live === 'string' && live ? { live } : {}), ...(from === 4 && drafts ? { drafts: draftsIn(drafts) } : {}) };
};

const isEmpty = (d: SavedDraft): boolean => !d.text.trim() && !d.files?.length;

/** 送信欄に本文を戻したときの中身。書きかけがあれば消さず、戻した本文を前に置く（Claude Code の端末が、待たせた発言を入力欄へ戻すときと同じ並び）。 */
export const joinDraft = (text: string, draft: string): string => (draft.trim() ? `${text}\n${draft}` : text);

/** 打つたびに保存値のファイルを書かないよう、止まってから書く。 */
export const SAVE_DELAY_MS = 500;

type Later = (fn: () => void) => () => void;
const later: Later = (fn) => {
  const timer = setTimeout(fn, SAVE_DELAY_MS);
  return () => clearTimeout(timer);
};

/** 保存値の持ち主。wait は待ってから呼ぶ口で、返した関数で取り消す（テストが差し替える）。 */
export const createChatStore = (initial: ChatState | undefined, save: (s: ChatState) => void, wait: Later = later) => {
  let state: ChatState = initial ?? { cwd: '' };
  /** 添付の中身。葉が動いている間だけ持つ。 */
  const attached = new Map<string, Attachment[]>();
  let cancel: (() => void) | undefined;
  const stop = (): void => {
    cancel?.();
    cancel = undefined;
  };
  const write = (): void => {
    stop();
    save(state);
  };
  const attachmentsOf = (id: string): Attachment[] => attached.get(id) ?? [];
  /** 前に添えてあったが、中身が残っていないものの名前。 */
  const lostOf = (id: string): string[] => (attachmentsOf(id).length ? [] : (state.drafts?.[id]?.files ?? []));
  /** attachments を省くと添付を変えず、中身の残っていない添付の知らせも残す。 */
  const setDraft = (id: string, { text }: { text: string }, attachments?: Attachment[]): void => {
    const next = attachments ?? attachmentsOf(id);
    const files = attachments ? next.map((a) => a.name) : (state.drafts?.[id]?.files ?? []);
    if (next.length) attached.set(id, next);
    else attached.delete(id);
    const draft: SavedDraft = { text, ...(files.length ? { files } : {}) };
    const { [id]: _old, ...rest } = state.drafts ?? {};
    state = { ...state, drafts: isEmpty(draft) ? rest : { ...rest, [id]: draft } };
    stop();
    cancel = wait(write);
  };
  const draftOf = (id: string): SavedDraft => state.drafts?.[id] ?? { text: '' };
  return {
    get: (): ChatState => state,
    patch: (p: Partial<ChatState>): void => {
      state = { ...state, ...p };
      write();
    },
    draftOf,
    attachmentsOf,
    lostOf,
    setDraft,
    /** 本文を書きかけの前に足す。 */
    fill: (id: string, text: string): void => setDraft(id, { text: joinDraft(text, draftOf(id).text) }),
    /** 引き継いだ次の会話へ、書きかけを移す。 */
    moveDraft: (from: string, to: string): void => {
      const d = draftOf(from);
      if (isEmpty(d)) return;
      const files = attachmentsOf(from);
      setDraft(from, { text: '' }, []);
      setDraft(to, { text: joinDraft(d.text, draftOf(to).text) }, [...files, ...attachmentsOf(to)]);
    },
    /** 葉を止めるときの保存値。待っている書き込みは、止める側が書くのでやめる。 */
    close: (): ChatState => {
      stop();
      return state;
    },
  };
};

export type ChatStore = ReturnType<typeof createChatStore>;

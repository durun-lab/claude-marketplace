// コンテキスト（1 つの仕事に属する会話・資料を束ねる単位）の契約。設計は docs/context.md。
// サーバーもこの型を読む（型だけ）。タスク・メモ・外の参照・引き継ぎの記録は、それぞれの単位で足す。
import type { Intent } from './index.ts';
import type { ConversationId, ResourceWatcher, Sender } from './sessions.ts';

export type ContextId = string;
export type ContextRefId = string;

/** 資源 contexts の 1 行。一覧に使う。closed は窓を片付けただけで、会話は動いている。 */
export type ContextSummary = {
  id: ContextId;
  name: string;
  state: 'open' | 'closed';
  conversations: ConversationId[];
  updatedAt: number;
};

/** コンテキストに加わった会話。startedBy は会話を始めた送り手。 */
export type ContextMember = { conversation: ConversationId; role?: string; startedBy: Sender; joinedAt: number };

/** 資料の葉の Intent。target は資料の id。資料を出すアプリの id が type になる。 */
export type DocIntent = Intent & { type: 'doc'; target: ContextRefId; context: ContextId };

/** 資料。持ち主はコンテキストで、足した会話ではない。葉を閉じても残り、intent で開き直す。 */
export type ContextRef = { id: ContextRefId; kind: 'doc'; intent: DocIntent; title: string; addedBy: Sender; addedAt: number };

/** 資源 context/<id> の中身。 */
export type Context = ContextSummary & {
  goal: string;
  members: ContextMember[];
  refs: ContextRef[];
};

/** id ごとに置き換える列の差分。 */
export type ListPatch<T, K> = { upsert: T[]; remove: K[] };

export type ContextsPatch = ListPatch<ContextSummary, ContextId>;
/** 資源 context/<id> の差分。summary は名前・状態・会話の列を丸ごと置き換え、列は id ごとに置き換える。 */
export type ContextPatch = { summary?: ContextSummary; goal?: string; members?: ListPatch<ContextMember, ConversationId>; refs?: ListPatch<ContextRef, ContextRefId> };

/** 資料の本文。 */
export type ContextDoc = { ref: ContextRef; body: string };

/** capability contexts.control。書く操作を足す。 */
export type ContextsControl = {
  /** 窓を片付けて配置をしまう。会話は止めない。 */
  close: (id: ContextId) => Promise<void>;
  /** しまった配置を戻す。 */
  reopen: (id: ContextId) => Promise<void>;
};

/** capability contexts。読むだけ。ほかのコンテキストも読める。 */
export type ContextsHost = {
  list: () => Promise<ContextSummary[]>;
  watch: (w: ResourceWatcher<ContextSummary[], ContextsPatch>) => void;
  read: (id: ContextId) => Promise<Context>;
  watchOne: (id: ContextId, w: ResourceWatcher<Context, ContextPatch>) => void;
  /** 資料の本文を読む。無ければ reject する。 */
  doc: (id: ContextId, ref: ContextRefId) => Promise<ContextDoc>;
};

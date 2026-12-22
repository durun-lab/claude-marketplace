// コンテキスト（1 つの仕事に属する会話・資料・タスクを束ねる単位）の契約。設計は docs/context.md。
// サーバーもこの型を読む（型だけ）。引き継ぎの記録は、その単位で足す。
import type { Intent } from './index.ts';
import type { ConversationId, ResourceWatcher, Sender } from './sessions.ts';

export type ContextId = string;
export type ContextRefId = string;
export type ContextTaskId = string;

/** 資源 contexts の 1 行。一覧に使う。closed は窓を片付けただけで、会話は動いている。 */
export type ContextSummary = {
  id: ContextId;
  name: string;
  state: 'open' | 'closed';
  conversations: ConversationId[];
  /** タスクの進み具合。中身の列 tasks と名前を分ける。 */
  progress: { completed: number; total: number };
  updatedAt: number;
};

/** コンテキストに加わった会話。startedBy は会話を始めた送り手。 */
export type ContextMember = { conversation: ConversationId; role?: string; startedBy: Sender; joinedAt: number };

/** 資料の葉の Intent。target は資料の id。資料を出すアプリの id が type になる。 */
export type DocIntent = Intent & { type: 'doc'; target: ContextRefId; context: ContextId };

/** 外の参照を開く葉の Intent。target は URL で、アプリ「ブラウザ」が開く。 */
export type LinkIntent = Intent & { type: 'browser'; target: string; context: ContextId };

/** 資料（doc）と外の参照（link）。持ち主はコンテキストで、足した会話ではない。葉を閉じても残り、intent で開き直す。 */
export type ContextRef = {
  id: ContextRefId;
  kind: 'doc' | 'link';
  intent: Intent;
  title: string;
  /** 外の参照の担当の会話。ほかの会話は、空のときだけ取れる。 */
  owner?: ConversationId;
  addedBy: Sender;
  addedAt: number;
};

export type ContextTaskState = 'pending' | 'in_progress' | 'completed';
/** 会話どうしが分け持つ仕事の 1 つ。parent で木になり、blockedBy は先に終わるのを待つタスク。 */
export type ContextTask = {
  id: ContextTaskId;
  title: string;
  state: ContextTaskState;
  parent?: ContextTaskId;
  blockedBy?: ContextTaskId[];
  ref?: ContextRefId;
  /** 担当の会話。ほかの会話は、空のときだけ取れる。 */
  assignee?: ConversationId;
};

export type ContextNoteKind = 'note' | 'decision';
/** メモと決めたこと。追記だけで、変えたり消したりしない。by は書いた送り手。 */
export type ContextNote = { id: string; kind: ContextNoteKind; text: string; by: Sender; at: number };

/** 資源 context/<id> の中身。 */
export type Context = ContextSummary & {
  goal: string;
  members: ContextMember[];
  refs: ContextRef[];
  tasks: ContextTask[];
  notes: ContextNote[];
};

/** id ごとに置き換える列の差分。 */
export type ListPatch<T, K> = { upsert: T[]; remove: K[] };

export type ContextsPatch = ListPatch<ContextSummary, ContextId>;
/** 資源 context/<id> の差分。summary は名前・状態・会話の列を丸ごと置き換え、列は id ごとに置き換える。notes は追記だけなので、足した行を後ろに付ける。 */
export type ContextPatch = { summary?: ContextSummary; goal?: string; members?: ListPatch<ContextMember, ConversationId>; refs?: ListPatch<ContextRef, ContextRefId>; tasks?: ListPatch<ContextTask, ContextTaskId>; notes?: { append: ContextNote[] } };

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

// コンテキスト（1 つの仕事に属する会話・資料・タスクを束ねる単位）の契約。設計は docs/context.md。
// サーバーもこの型を読む（型だけ）。
import type { Intent } from './index.ts';
import type { ConversationId, ResourceWatcher, Sender, Unwatch } from './sessions.ts';

export type ContextId = string;
export type ContextRefId = string;
export type ContextTaskId = string;

/** 資源 contexts の 1 行。一覧に使う。closed は窓を片付けただけで、会話は動いている。 */
export type ContextSummary = {
  id: ContextId;
  name: string;
  state: 'open' | 'closed';
  /** 引き継ぎ済みの会話は含めない。 */
  conversations: ConversationId[];
  /** タスクの進み具合。中身の列 tasks と名前を分ける。 */
  progress: { completed: number; total: number };
  updatedAt: number;
};

/** コンテキストに加わった会話。startedBy は会話を始めた送り手。 */
export type ContextMember = {
  conversation: ConversationId;
  role?: string;
  startedBy: Sender;
  joinedAt: number;
  /** 引き継ぎでつながる前と次の会話。次がある会話は引き継ぎ済みで、止まっていて leftAt を持つ。 */
  replaces?: ConversationId;
  replacedBy?: ConversationId;
  leftAt?: number;
};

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
  /** 人間が一覧から外した資料。本文は残り、id を指せば読める。 */
  hidden?: boolean;
  /** 人間が並べ替えた順。無い行は、足した順で後ろに並べる。 */
  position?: number;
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

/** 引き継ぎの記録。追記だけで、変えたり消したりしない。note は前の会話が書いた引き継ぎ書で、書けなかったときは無い。 */
export type Handover = { id: string; from: ConversationId; to: ConversationId; note?: string; startedBy: Sender; at: number };

/** 資源 context/<id> の中身。 */
export type Context = ContextSummary & {
  goal: string;
  members: ContextMember[];
  refs: ContextRef[];
  tasks: ContextTask[];
  notes: ContextNote[];
  handovers: Handover[];
};

/** id ごとに置き換える列の差分。 */
export type ListPatch<T, K> = { upsert: T[]; remove: K[] };

export type ContextsPatch = ListPatch<ContextSummary, ContextId>;
/** 資源 context/<id> の差分。summary は名前・状態・会話の列を丸ごと置き換え、列は id ごとに置き換える。notes と handovers は追記だけなので、足した行を後ろに付ける。 */
export type ContextPatch = { summary?: ContextSummary; goal?: string; members?: ListPatch<ContextMember, ConversationId>; refs?: ListPatch<ContextRef, ContextRefId>; tasks?: ListPatch<ContextTask, ContextTaskId>; notes?: { append: ContextNote[] }; handovers?: { append: Handover[] } };

/** 資料の本文。 */
export type ContextDoc = { ref: ContextRef; body: string };

/** 人間が変えるコンテキストの名前と目的。渡した項目だけを変え、goal は空文字で消す。 */
export type ContextAbout = { name?: string; goal?: string };

/** 資料の整理。渡した項目だけを変える。move は、出ている隣の資料と順を入れ替える。 */
export type ContextDocChange = { title?: string; hidden?: boolean; move?: 'up' | 'down' };

/** capability contexts.control。書く操作を足す。 */
export type ContextsControl = {
  /** 名前と目的を変える。空の名前や長すぎる値は、理由を message に入れて reject する。 */
  update: (id: ContextId, about: ContextAbout) => Promise<void>;
  /** 資料の整理。断る理由は message に入れて reject する。 */
  updateDoc: (id: ContextId, ref: ContextRefId, change: ContextDocChange) => Promise<void>;
  /** 窓を片付けて配置をしまう。会話は止めない。 */
  close: (id: ContextId) => Promise<void>;
  /** しまった配置を戻す。 */
  reopen: (id: ContextId) => Promise<void>;
  /**
   * 新しい会話を立てて仕事を渡し、前の会話を止める。戻り値の to が次の会話。
   * note（引き継ぎ書）を省くと、前の会話に書かせてから渡すので、解けるまでに 1 ターンかかる。できなければ理由を message に入れて reject する。
   */
  handover: (conversation: ConversationId, opts?: { note?: string }) => Promise<Handover>;
};

/** capability contexts。読むだけ。ほかのコンテキストも読める。 */
export type ContextsHost = {
  list: () => Promise<ContextSummary[]>;
  watch: (w: ResourceWatcher<ContextSummary[], ContextsPatch>) => Unwatch;
  read: (id: ContextId) => Promise<Context>;
  watchOne: (id: ContextId, w: ResourceWatcher<Context, ContextPatch>) => Unwatch;
  /** 資料の本文を読む。無ければ reject する。 */
  doc: (id: ContextId, ref: ContextRefId) => Promise<ContextDoc>;
};

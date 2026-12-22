// 外の参照（PR・JIRA・URL）と担当の決まり。参照の行は資料と同じ列（context_refs）に置く。
// 確かめてから書くまでを同期で済ませ、2 つの会話が同じ参照の担当を取れないようにする。
import type { ContextId, ContextPatch, ContextRef, LinkIntent } from '@durun-os/sdk/contexts';
import type { ConversationId, Sender } from '@durun-os/sdk/sessions';
import type { ContextStore, MemberRow, RefRow } from './contextStore.ts';

type Options = { store: ContextStore; publish: (id: ContextId, patch: Omit<ContextPatch, 'summary'>) => void; now: () => number; newId: () => string; isAway: (conversation: ConversationId) => boolean };

export type LinkArgs = { url: string; title: string | undefined; claim: boolean };

/** 葉で開くので http と https に限る。表記の違いで同じ参照が 2 行にならないよう、そろえた形を返す。 */
const normalize = (url: string): string => {
  const parsed = URL.canParse(url.trim()) ? new URL(url.trim()) : undefined;
  if (parsed?.protocol !== 'http:' && parsed?.protocol !== 'https:') throw new Error('url には http か https の URL を渡してください。');
  return parsed.href;
};

/** 命令の引数は何が来るか分からないので、型を確かめてから権威へ渡す。 */
export const parseLink = (args: Record<string, unknown>): LinkArgs => {
  if (typeof args.url !== 'string' || !args.url.trim()) throw new Error('url を渡してください。');
  if (args.title !== undefined && typeof args.title !== 'string') throw new Error('title は文字列で渡してください。');
  if (![undefined, true, false, 'true', 'false'].includes(args.claim as boolean)) throw new Error('claim は true か false で渡してください。');
  return { url: args.url, title: args.title, claim: args.claim !== false && args.claim !== 'false' };
};

/** actor と、actor を始めた会話を順にさかのぼった列。人間が始めた会話で終わる。 */
export const startersOf = (members: Pick<MemberRow, 'conversation' | 'startedBy'>[], actor: ConversationId): ConversationId[] => {
  const seen = new Set<ConversationId>();
  for (let id: ConversationId | undefined = actor; id !== undefined && !seen.has(id); ) {
    seen.add(id);
    const by: Sender | undefined = members.find((m) => m.conversation === id)?.startedBy;
    id = by?.kind === 'agent' ? by.id : undefined;
  }
  return [...seen];
};

/** 担当本人と、担当が始めた会話（その先で始めた会話を含む）は、担当の代わりに進められる。 */
const actsFor = (members: MemberRow[], actor: ConversationId, owner: ConversationId): boolean => startersOf(members, actor).includes(owner);

/** 参照の担当が actor の代わりの利かない会話なら、その会話を返す。actor の無い人間の操作は止めない。 */
export const ownedElsewhere = (refs: RefRow[], members: MemberRow[], actor: ConversationId | undefined, isAway: (conversation: ConversationId) => boolean) => (refId: string): ConversationId | undefined => {
  const owner = refs.find((r) => r.id === refId)?.owner;
  return actor && owner && !isAway(owner) && !actsFor(members, actor, owner) ? owner : undefined;
};

export const createContextLinks = ({ store, publish, now, newId, isAway }: Options) => {
  const linksOf = (context: ContextId): RefRow[] => store.refs(context).filter((r) => r.kind === 'link');

  const emit = ({ context, ...ref }: RefRow): ContextRef => {
    publish(context, { refs: { upsert: [ref], remove: [] } });
    return ref;
  };

  const found = (context: ContextId, refId: string): RefRow => {
    const row = linksOf(context).find((r) => r.id === refId);
    if (!row) throw new Error(`このコンテキストに外の参照 ${refId} はありません`);
    return row;
  };

  const checkMember = (context: ContextId, conversation: ConversationId): void => {
    if (!store.members(context).some((m) => m.conversation === conversation)) throw new Error(`会話 ${conversation} はこのコンテキストにいません`);
  };

  const addLink = (context: ContextId, l: { url: string; title: string | undefined; addedBy: Sender; owner?: ConversationId }): ContextRef => {
    if (!store.get(context)) throw new Error(`コンテキスト ${context} はありません`);
    const url = normalize(l.url);
    if (linksOf(context).some((r) => r.intent.target === url)) throw new Error(`${url} はすでにこのコンテキストにあります`);
    const title = l.title?.trim();
    if (!title) throw new Error('title を渡してください。');
    if (l.owner) checkMember(context, l.owner);
    const intent: LinkIntent = { action: 'view', type: 'browser', target: url, context };
    const row: RefRow = { context, id: newId(), kind: 'link', intent, title, ...(l.owner ? { owner: l.owner } : {}), addedBy: l.addedBy, addedAt: now() };
    store.addRef(row);
    return emit(row);
  };

  const writeOwner = (row: RefRow, owner: ConversationId | undefined): ContextRef => {
    store.setOwner(row.context, row.id, owner, now());
    const { owner: _previous, ...rest } = row;
    return emit({ ...rest, ...(owner ? { owner } : {}) });
  };

  /** 担当が空か、担当の会話がアーカイブかゴミ箱にある参照を取る。すでに自分が担当なら何も書かない。 */
  const claimRef = (context: ContextId, refId: string, conversation: ConversationId): ContextRef => {
    const row = found(context, refId);
    checkMember(context, conversation);
    const vacant = !row.owner || (row.owner !== conversation && isAway(row.owner));
    if (!vacant && row.owner !== conversation) throw new Error(`外の参照「${row.title}」は会話 ${row.owner} が担当しています。担当の会話へ context tell で伝えてください`);
    if (vacant) return writeOwner(row, conversation);
    const { context: _context, ...ref } = row;
    return ref;
  };

  /** 担当を外す。actor は書く会話で、ほかの会話の担当は外せない。人間の操作では省く。 */
  const releaseRef = (context: ContextId, refId: string, actor?: ConversationId): ContextRef => {
    const row = found(context, refId);
    if (actor && row.owner && row.owner !== actor) throw new Error(`外の参照「${row.title}」は会話 ${row.owner} が担当しています。担当は外せません`);
    return writeOwner(row, undefined);
  };

  /** 会話が参照を足す。同じ URL があれば足さずに、claim のときだけ担当を取る。 */
  const link = (context: ContextId, l: LinkArgs & { conversation: ConversationId }): { ref: ContextRef; added: boolean } => {
    const url = normalize(l.url);
    const known = linksOf(context).find((r) => r.intent.target === url);
    if (!known) return { ref: addLink(context, { url, title: l.title, addedBy: { kind: 'agent', id: l.conversation }, ...(l.claim ? { owner: l.conversation } : {}) }), added: true };
    if (l.claim) return { ref: claimRef(context, known.id, l.conversation), added: false };
    const { context: _context, ...ref } = known;
    return { ref, added: false };
  };

  return { addLink, claimRef, releaseRef, link };
};

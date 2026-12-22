// コンテキストの要約。命令 show の答えと、足した会話の最初の発言が、同じ材料をここで組み立てる。
import type { Context, ContextTaskState } from '@durun-os/sdk/contexts';
import type { Conversation, ConversationPlace, ConversationState } from '@durun-os/sdk/sessions';
import { notesSummary } from './contextNotes.ts';

/** 会話の題名・状態・作業フォルダを引く口。読むだけで claude を起動しない。 */
export type Look = {
  titleOf: (conversation: string) => string | undefined;
  conversationOf: (conversation: string) => Conversation | undefined;
  /** 作業フォルダを比べるキー。 */
  dirKey: (dir: string) => string;
};

type MemberSummary = { id: string; title?: string; role?: string; state?: ConversationState; cwd?: string; you?: true; replaces?: string; replacedBy?: string; place?: ConversationPlace };
/** 同じ作業フォルダで動く 2 つ以上の会話。 */
export type SharedCwd = { cwd: string; conversations: string[] };
type LinkSummary = { id: string; title: string; url: string; owner?: string };
export type Summary = Pick<Context, 'id' | 'name' | 'goal' | 'state' | 'progress' | 'tasks'> & {
  conversations: MemberSummary[];
  sharedCwd?: SharedCwd[];
  docs: { id: string; title: string }[];
  links: LinkSummary[];
} & ReturnType<typeof notesSummary>;

export const NOT_RUNNING: readonly (ConversationState | undefined)[] = ['stopped', 'failed', undefined];

/** 止まっている会話はファイルを書かないので数えない。you は今から動くか、今呼んでいる会話なので、いつも数える。 */
const sharedCwdOf = (members: MemberSummary[], dirKey: Look['dirKey']): SharedCwd[] => {
  const byDir = new Map<string, SharedCwd>();
  for (const m of members) {
    if (!m.cwd || (!m.you && NOT_RUNNING.includes(m.state))) continue;
    const key = dirKey(m.cwd);
    const known = byDir.get(key);
    if (known) known.conversations.push(m.id);
    else byDir.set(key, { cwd: m.cwd, conversations: [m.id] });
  }
  return [...byDir.values()].filter((s) => s.conversations.length > 1);
};

/** you は読み手の会話。 */
export const summarize = (c: Context, look: Look, you?: string): Summary => {
  const conversations = c.members.map((m): MemberSummary => {
    const now = look.conversationOf(m.conversation);
    return { id: m.conversation, title: look.titleOf(m.conversation), ...(m.role ? { role: m.role } : {}), ...(now ? { state: now.state, cwd: now.cwd } : {}), ...(now?.place ? { place: now.place } : {}), ...(m.conversation === you ? { you: true } : {}), ...(m.replaces ? { replaces: m.replaces } : {}), ...(m.replacedBy ? { replacedBy: m.replacedBy } : {}) };
  });
  const sharedCwd = sharedCwdOf(conversations, look.dirKey);
  const docs = c.refs.filter((r) => r.kind === 'doc' && !r.hidden).map((r) => ({ id: r.id, title: r.title }));
  const links = c.refs.filter((r) => r.kind === 'link').map((r): LinkSummary => ({ id: r.id, title: r.title, url: String(r.intent.target), ...(r.owner ? { owner: r.owner } : {}) }));
  return { id: c.id, name: c.name, goal: c.goal, state: c.state, conversations, ...(sharedCwd.length ? { sharedCwd } : {}), docs, links, progress: c.progress, tasks: c.tasks, ...notesSummary(c.notes) };
};

/** id の会話と同じ作業フォルダで動く、ほかの会話の id。 */
export const sharingWith = (s: Summary, id: string): string[] => s.sharedCwd?.find((x) => x.conversations.includes(id))?.conversations.filter((x) => x !== id) ?? [];

// 最初の発言がコンテキストウィンドウを大きく埋めないように、列ごとに件数を絞る。
const MAX_LINES = 30;
const TASK_STATE: Record<ContextTaskState, string> = { pending: '未着手', in_progress: '進行中', completed: '完了' };

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
// 題名は最初の発言の全文になることがあり、並べると要約より長くなる。
const TITLE_CHARS = 40;
const short = (s: string): string => (s.length > TITLE_CHARS ? `${s.slice(0, TITLE_CHARS)}…` : s);
export const nameOf = (title: string | undefined, id: string): string => `「${short(oneLine(title ?? '')) || '名前なし'}」（conversation: ${id}）`;

const section = (title: string, lines: string[]): string[] => {
  if (!lines.length) return [];
  const rest = lines.length - MAX_LINES;
  return [`${title}:`, ...lines.slice(0, MAX_LINES).map((l) => `- ${l}`), ...(rest > 0 ? [`- ほかに ${rest} 件（context show で読めます）`] : [])];
};

/** 新しいものほど今の仕事に効くので、多ければ古いほうを省く。並びは書いた順のまま。 */
const latest = (title: string, lines: string[]): string[] => {
  const rest = lines.length - MAX_LINES;
  return rest > 0 ? [`${title}（新しい ${MAX_LINES} 件。前の ${rest} 件は context show で読めます）:`, ...lines.slice(-MAX_LINES).map((l) => `- ${l}`)] : section(title, lines);
};

/** 要約の後に添える、続きの読み方。 */
export const READ_MORE = '今の中身は durun-os ツールの context show、会話の発言は context history で読めます。';

/** 要約を最初の発言に載せる文にする。引き継ぎ済みの会話と、アーカイブかゴミ箱にある会話は働かないので載せない。中身のある列だけを並べるので、列が増えたら section を 1 つ足す。 */
export const summaryText = (s: Summary): string => {
  const titles = new Map(s.conversations.map((c) => [c.id, c.title]));
  const you = s.conversations.find((c) => c.you);
  const sharing = you ? sharingWith(s, you.id) : [];
  const open = s.tasks.filter((t) => t.state !== 'completed');
  const holder = (id: string): string => (id === you?.id ? '担当 あなた' : `担当 ${nameOf(titles.get(id), id)}`);
  return [
    `コンテキスト: ${oneLine(s.name)}`,
    ...(s.goal ? [`目的: ${oneLine(s.goal)}`] : []),
    ...(you?.role ? [`あなたの役割: ${you.role}`] : []),
    ...section('会話', s.conversations.filter((c) => !c.replacedBy && !c.place).map((c) => [nameOf(c.title, c.id), ...(c.you ? ['あなた'] : []), ...(c.role ? [`役割 ${c.role}`] : []), ...(c.cwd ? [`作業フォルダ ${c.cwd}`] : [])].join('、'))),
    ...(sharing.length ? [`同じ作業フォルダで動いている会話: ${sharing.map((id) => nameOf(titles.get(id), id)).join('、')}。同じファイルを同時に書くと上書きになるので、書くファイルを分けてください。`] : []),
    ...section(`終わっていないタスク（完了 ${s.progress.completed}/${s.progress.total}）`, open.map((t) => `${oneLine(t.title)}（task: ${t.id}）、${TASK_STATE[t.state]}${t.assignee ? `、${holder(t.assignee)}` : ''}`)),
    ...section('資料（本文は context read-doc の doc に id を渡すと読めます）', s.docs.map((d) => `${oneLine(d.title)}（doc: ${d.id}）`)),
    ...section('外の参照', s.links.map((l) => `${oneLine(l.title)} ${l.url}${l.owner ? `、${holder(l.owner)}` : ''}`)),
    ...latest('決めたこと', s.decisions.map((n) => oneLine(n.text))),
    ...latest('メモ', s.notes.map((n) => oneLine(n.text))),
  ].join('\n');
};

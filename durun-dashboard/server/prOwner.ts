// PR の担当セッションと、担当へ知らせるレビュー。1 つの PR を担当するセッションを 1 つに決め、同じ指摘に複数のセッションが動き出さないようにする。
// store を読むと本物のデータに触れるので、ここでは受け取った値だけで決める。
import type { AgentTask } from '../shared/types.ts';

type Candidate = { id: string; archived?: boolean; parent?: string; authoredPrs?: string[]; agentTasks?: AgentTask[] };

const TASK_RANK: Record<AgentTask['status'], number> = { in_progress: 0, pending: 1, completed: 2 };

/**
 * url の PR の担当セッションの id。担当なしなら undefined。
 * 人間が画面で決めた担当（overrides）を先に使い、空文字なら担当なしにする。無ければ create_pr で作ったセッション、その次に PR を ticket にしたタスクを持つセッション（作業中、未着手、完了の順）。
 * アーカイブしたセッションは担当にしないので、担当がアーカイブされると次の候補へ移る。
 */
export const ownerOf = (url: string, sessions: Record<string, Candidate>, overrides: Record<string, string> = {}): string | undefined => {
  const live = Object.values(sessions).filter((s) => !s.archived);
  const chosen = overrides[url];
  if (chosen === '') return undefined;
  if (chosen && live.some((s) => s.id === chosen)) return chosen;
  const author = live.find((s) => s.authoredPrs?.includes(url));
  if (author) return author.id;
  const rank = (s: Candidate): number => Math.min(...(s.agentTasks ?? []).filter((t) => t.ticket === url).map((t) => TASK_RANK[t.status]));
  return live
    .filter((s) => Number.isFinite(rank(s)))
    .sort((a, b) => rank(a) - rank(b))[0]?.id;
};

/** s が url の PR の担当か。スナップショットのたびに全セッションの全 PR で呼ぶので、担当の候補になる PR だけ、全セッションを見て確かめる。 */
export const owns = (s: Candidate, url: string, sessions: Record<string, Candidate>, overrides: Record<string, string> = {}): boolean =>
  (overrides[url] === s.id || !!s.authoredPrs?.includes(url) || !!s.agentTasks?.some((t) => t.ticket === url)) && ownerOf(url, sessions, overrides) === s.id;

/** id のセッションが owner か、owner が start_session で起動した子孫か。担当が任せた子セッションは、担当と同じく PR を進めてよい。 */
export const actsFor = (id: string, owner: string, sessions: Record<string, Candidate>): boolean => {
  const seen = new Set<string>();
  for (let s: Candidate | undefined = sessions[id]; s && !seen.has(s.id); s = s.parent ? sessions[s.parent] : undefined) {
    if (s.id === owner) return true;
    seen.add(s.id);
  }
  return false;
};

export type Review = { id: string; state: string; body: string; url: string; submittedAt: number; author: string; bot: boolean };
export type AuthoredPr = { url: string; number: number; title: string; reviews: Review[] };

// 続けて付いたレビュー（bot が数件まとめて付けるなど）を 1 通にするため、最後のレビューからこれだけ静まるまで待つ。
export const REVIEW_QUIET_MS = 60_000;

/**
 * 知らせるレビュー。since より後に付き、まだ知らせておらず、自分（me）が付けたものでないもの。
 * 自分のレビューは、エージェントがスレッドへ返信したときにもできるので除く。最後のレビューから REVIEW_QUIET_MS たっていない PR は、次の回へ回す。
 */
export const newReviews = (pr: AuthoredPr, seen: string[], since: number, me: string, now: number): Review[] => {
  const fresh = pr.reviews.filter((r) => r.submittedAt > since && !seen.includes(r.id) && r.author !== me);
  if (!fresh.length || now - Math.max(...fresh.map((r) => r.submittedAt)) < REVIEW_QUIET_MS) return [];
  return fresh;
};

const STATE_LABEL: Record<string, string> = { APPROVED: '承認', CHANGES_REQUESTED: '変更要求', COMMENTED: 'コメント', DISMISSED: '取り下げ' };
const BODY_CHARS = 300;

/** 担当セッションへ送る 1 通。人間の発言として届くので、ダッシュボードからの知らせだと分かるよう書き出す。 */
export const reviewMessage = (pr: AuthoredPr, reviews: Review[]): string => {
  const lines = reviews.map((r) => {
    const body = r.body.trim().replace(/\s+/g, ' ');
    const clipped = body.length > BODY_CHARS ? `${body.slice(0, BODY_CHARS)}…` : body;
    return `- ${r.author}${r.bot ? '（bot）' : ''}: ${STATE_LABEL[r.state] ?? r.state}${clipped ? `「${clipped}」` : ''} ${r.url}`;
  });
  return [`[durun-dashboard の知らせ] 担当している PR #${pr.number}（${pr.title}）にレビューが付きました。`, ...lines, '', '指摘とスレッドを読み、対応が要るものを進めてください。'].join('\n');
};

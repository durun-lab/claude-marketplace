// 画面に出す全体像を、Claude Code のファイル、外部の情報源、ダッシュボードの状態から組み立てる。
import fs from 'node:fs';
import path from 'node:path';
import { type Attention, type BgTask, promptKind, type Session, type SessionStatus, type Snapshot, type Subagent, type TimelineRow, type Usage } from '../shared/types.ts';
import { authRequests, claudeLoginState } from './auth.ts';
import { DEFAULT_CACHE_MINUTES, cacheVersion } from './cache.ts';
import * as claude from './claude.ts';
import { DEFAULT_SUSPEND_MINUTES, accountNames, autoActionOf, isAllowable, trashOf } from './deliver.ts';
import { isHelperSession } from './haiku.ts';
import { improveState, workflowNameOf, workflowState } from './workflow.ts';
import { slackKeyOf, slackLinksIn } from './slack.ts';
import { idTokensIn, sessionIdOf } from '../shared/sessionIds.ts';
import { badgeIssue, badgeOf, badgePr, cachedPr, findJiraKeys, jiraBase, jiraIssue, jiraKeyOfUrl, jiraRefreshedAt, mentionedBadges, prPending } from './integrations.ts';
import { hasJev } from './jev.ts';
import { notionEnabled } from './notion.ts';
import { proofCommentedAt } from './proofFiles.ts';
import { accountRateLimits, currentRateLimits } from './rateLimits.ts';
import { viewTasks } from './agentTasks.ts';
import { owns } from './prOwner.ts';
import { ensureSession, newId, persist, state, type SessionMeta } from './store.ts';
import { TIMELINE_KEEP_MS, noteTimeline } from './timeline.ts';
import { type Conversation, peekReplies, peekSummary, peekWaiting } from './suggest.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 終了してからこの期間を過ぎたセッションは会話ログを読まない。 */
const LISTED_AFTER_END_MS = 14 * DAY_MS;
const MAX_TIMELINE_POINTS = 200;
const MAX_MESSAGE_CHARS = 4000;
const HAIKU_WINDOW = 200_000;
const DEFAULT_WINDOW = 1_000_000;
const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');

/** worktree（.claude/worktrees/x や .worktrees/x）は元のリポジトリ名でまとめる。 */
export const repoName = (cwd: string): string => path.basename(cwd.replace(/\/(\.claude\/worktrees|\.worktrees)\/.*$/, ''));

/** テーマを付けていないセッションは、リポジトリ名をテーマにする。 */
const themeOf = (meta: SessionMeta): string => meta.theme ?? repoName(meta.cwd);

/**
 * テーマの名前を変える。リポジトリ名のテーマに入っていたセッションにも、新しい名前を付ける。
 * 画面はテーマの前後の空白を除いてまとめるので、比べるときも除く。
 */
export const renameTheme = (sessions: SessionMeta[], from: string, to: string): void => {
  for (const meta of sessions) if (themeOf(meta).trim() === from) meta.theme = to;
};

/** セッションを別のテーマへ移す。start_session で起動した子孫のセッションも、同じテーマへ移す。 */
export const moveToTheme = (sessions: SessionMeta[], id: string, theme: string | undefined): void => {
  for (const meta of sessions) {
    if (meta.id !== id) continue;
    meta.theme = theme;
    for (const child of sessions) if (child.parent === id) moveToTheme(sessions, child.id, theme);
  }
};

/** 人間が並べ替えた順に従う。並べ替えた後に現れたテーマは、並べ替えたものより前に、名前の順で置く。 */
export const arrangeThemes = (themes: string[], order: string[]): string[] => {
  const rank = new Map(order.map((t, i) => [t, i]));
  return themes.toSorted((a, b) => (rank.get(a) ?? -1) - (rank.get(b) ?? -1) || a.localeCompare(b, 'ja'));
};

// ponytail: statusline が無いときの上限はモデル名からの推定。現行は Haiku だけが 200K で、他は 1M。
const defaultWindow = (model: string | undefined): number => (model?.includes('haiku') ? HAIKU_WINDOW : DEFAULT_WINDOW);

const downsample = (points: [number, number][]): [number, number][] => {
  if (points.length <= MAX_TIMELINE_POINTS) return points;
  const step = points.length / MAX_TIMELINE_POINTS;
  const sampled = Array.from({ length: MAX_TIMELINE_POINTS - 1 }, (_, i) => points[Math.floor(i * step)] as [number, number]);
  return [...sampled, points[points.length - 1] as [number, number]];
};

const buildUsage = (sessionId: string, log: claude.LogSummary | undefined, subs: claude.SubagentLog[]): Usage => {
  const sl = claude.readStatusline(sessionId);
  const contextWindow = sl?.windowSize ?? defaultWindow(log?.model);
  const contextTokens = log?.contextTokens ?? 0;
  // statusline はターミナルに描かれている間しか更新されないので、会話ログより新しいときだけ信じる。
  const exact = sl?.usedPercent != null && sl.mtime >= (log?.lastUsageAt ?? 0);
  const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, ...log?.totals };
  for (const { log: sub } of subs) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += sub.totals[k];
  return {
    model: log?.model ?? sl?.model,
    effort: sl?.effort,
    permissionMode: log?.permissionMode,
    contextTokens,
    contextWindow,
    contextPercent: exact ? (sl?.usedPercent ?? 0) : (contextTokens / contextWindow) * 100,
    exact,
    totals,
    costUsd: log?.costUsd,
    timeline: downsample(log?.timeline ?? []),
  };
};

/** 画面は発言を Markdown として「もっと読む」で全体を出すので、書式が崩れないよう、収まる最後の改行で切る。1 行が長すぎるときだけ行の途中で切る。 */
const clipMessage = (text: string | undefined): string | undefined => {
  if (!text || text.length <= MAX_MESSAGE_CHARS) return text;
  const end = text.lastIndexOf('\n', MAX_MESSAGE_CHARS);
  return text.slice(0, end > 0 ? end : MAX_MESSAGE_CHARS);
};

// 名前を付けていないセッションは「ディレクトリ名-16進数」か job id になる。
const isDefaultName = (name: string, cwd: string): boolean =>
  /^[0-9a-f]{8}$/.test(name) || (name.startsWith(`${path.basename(cwd)}-`) && /^[0-9a-f]+$/.test(name.slice(path.basename(cwd).length + 1)));

const displayName = (meta: SessionMeta, log: claude.LogSummary | undefined): string => {
  const custom = meta.transcriptPath && claude.readCustomTitle(meta.transcriptPath);
  const named = meta.name && !isDefaultName(meta.name, meta.cwd) ? meta.name : undefined;
  return meta.title ?? custom ?? named ?? log?.title ?? meta.name ?? path.basename(meta.cwd);
};

/** 実行中セッションの情報を、終了後も使えるよう保存する。 */
const rememberLive = (meta: SessionMeta, live: claude.LiveSession): void => {
  const next = {
    name: live.name,
    kind: live.kind,
    entrypoint: live.entrypoint,
    remoteUrl: live.bridgeSessionId ? `https://claude.ai/code/${live.bridgeSessionId}` : meta.remoteUrl,
    jobId: live.jobId,
    startedAt: live.startedAt,
  };
  if (Object.entries(next).some(([k, v]) => meta[k as keyof typeof next] !== v)) {
    Object.assign(meta, next);
    persist();
  }
};

// 1 回の応答を考える時間の上限の見込み。これより長く答えの無い通知は、届いた後にサブエージェントが止まったとみなす。
const REPLY_WAIT_MS = 5 * 60_000;

/**
 * サブエージェントが作業中か。SubagentHandback で結果を返して終わり、それ以外のツール呼び出しで止まっていれば作業中。
 * 文章で返し終えた後も、届いた通知や依頼に答えている間と、自分で動かしたバックグラウンドのタスクを待つ間は作業中とする。
 */
export const subagentRunning = (log: claude.LogSummary, alive: boolean, runningBg: Set<string>, now = Date.now()): boolean => {
  if (!alive || log.lastToolUse === 'SubagentHandback') return false;
  if (log.lastUsageAt === undefined || log.lastToolUse) return true;
  if (log.unanswered && now - (log.lastActivityAt ?? 0) < REPLY_WAIT_MS) return true;
  return [...log.bgTasks.keys()].some((id) => runningBg.has(id));
};

const toSubagent = (sub: claude.SubagentLog, alive: boolean, runningBg: Set<string>): Subagent => ({
  id: sub.id,
  type: sub.type,
  description: sub.description,
  model: sub.model,
  running: subagentRunning(sub.log, alive, runningBg),
  outputTokens: sub.log.totals.output,
});

/** バックグラウンドのタスクは Claude Code のプロセスの子なので、プロセスが終わるか起動し直すと止まる。 */
export const toBgTask = ({ outputFile: _, expiresAt: __, ...t }: claude.BgTaskLog, live: Pick<claude.LiveSession, 'startedAt'> | undefined): BgTask => {
  const orphan = !live || (!!live.startedAt && !!t.startedAt && t.startedAt < live.startedAt);
  return { ...t, status: t.status === 'running' && orphan ? 'stopped' : t.status };
};

// ponytail: 最後の発言が文章なら返し終えたとみなすので、API エラーなどの合成メッセージで止まったものも done になる。
// 分けるなら、model が <synthetic> の発言を除く。
export const stoppedStatus = (archived: boolean, log: Pick<claude.LogSummary, 'lastMessage' | 'lastToolUse'> | undefined): SessionStatus => {
  if (archived) return 'ended';
  return log?.lastMessage && !log.lastToolUse ? 'done' : 'interrupted';
};

/**
 * バックグラウンドのセッションは、AskUserQuestion で止まっても通知のフックを送らない。
 * そのため、入力待ちで最後のツールが AskUserQuestion なら、会話ログから質問を記録する。記録した質問は、端末のセッションと同じく次のフックで片付く。
 * 会話ログに書かれる前に届いた通知は権限の確認として記録されているので、質問に置き換える。
 * 人間が答えると、ダッシュボードはセッションを止めて再開する。答えが会話ログに載るまでの数秒は質問で止まったままに見えるので、答えた後に尋ねた質問だけを記録する。
 */
const recordBgQuestion = (meta: SessionMeta, log: claude.LogSummary | undefined, live: claude.LiveSession | undefined): void => {
  if (meta.kind !== 'bg' || live?.status !== 'idle' || log?.lastToolUse !== claude.ASK_TOOL) return;
  if (meta.replySeenAt > (log.lastQuestionsAt ?? Infinity)) return;
  if (state.attention.some((a) => a.sessionId === meta.id && a.kind === 'question')) return;
  const q = claude.questionDialog(log.lastQuestions ?? []);
  if (!q) return;
  state.attention = state.attention.filter((a) => a.sessionId !== meta.id || a.kind !== 'permission');
  state.attention.push({ id: newId(), kind: 'question', sessionId: meta.id, title: '質問', ...q, createdAt: Date.now() });
  persist();
};

type Scanned = { offset: number; prompts: string[]; slackLinks: string[]; idTokens: string[] };
const scans = new WeakMap<claude.LogSummary, Scanned>();

/**
 * 会話の文から拾う値。スナップショットは約 1 秒ごとに数百のセッションを組み直し、毎回すべての文をなめるとサーバーが数百ミリ秒止まる。
 * 要約は読み足すたびに offset が進むので、進むまでは前に拾った値を返す。
 */
const scanned = (log: claude.LogSummary): Scanned => {
  const hit = scans.get(log);
  if (hit?.offset === log.offset) return hit;
  const said = log.texts.flatMap((t) => (t.kind === 'tool' ? [] : [t.text]));
  const value = {
    offset: log.offset,
    prompts: log.texts.flatMap((t) => (t.kind === 'prompt' ? [t.text] : [])),
    slackLinks: slackLinksIn(said),
    idTokens: idTokensIn(said),
  };
  scans.set(log, value);
  return value;
};

const firstPromptOf = (log: claude.LogSummary | undefined): string | undefined => log?.texts.find((t) => t.kind === 'prompt')?.text;

/** バッジにする URL。人間がバッジに登録したものと、人間が依頼で触れたもの。 */
export const badgeUrls = (meta: SessionMeta, log: claude.LogSummary | undefined): string[] => [
  ...(meta.badges ?? []),
  ...mentionedBadges(log ? scanned(log).prompts : [], meta.cwd, meta.archived),
];

/** 「スレッド」のウィジェットに並べる参照。人間が足したものを先に、チャットに出たリンクを後に並べ、同じ会話と閉じたものは除く。 */
const slackRefs = (meta: SessionMeta, log: claude.LogSummary | undefined): string[] => {
  const byKey = new Map<string, string>();
  for (const ref of [...(meta.slack ?? []), ...(log ? scanned(log).slackLinks : [])]) {
    const key = slackKeyOf(ref);
    if (key && !byKey.has(key) && !meta.hiddenSlack?.includes(key)) byKey.set(key, ref);
  }
  return [...byKey.values()];
};

/** 関連セッション。人間が登録したものを先に、チャットに出た id を後に並べる。自分と親と子、人間が外したもの、一覧に無いものは除く。 */
const relatedOf = (meta: SessionMeta, log: claude.LogSummary | undefined, ids: string[]): string[] => {
  const said = (log ? scanned(log).idTokens : []).flatMap((t) => sessionIdOf(ids, t) ?? []);
  const family = (id: string): boolean => id === meta.id || id === meta.parent || state.sessions[id]?.parent === meta.id;
  return [...new Set([...(meta.related ?? []), ...said])].filter((id) => ids.includes(id) && !family(id) && !meta.hiddenRelated?.includes(id));
};

const warmedListeners = new Set<() => void>();

/** その場で読まずに裏へ回した会話ログを、読み終えたときに呼ぶ。読み終えた要約で配り直すために使う。 */
export const onLogWarmed = (fn: () => void): void => {
  warmedListeners.add(fn);
};

const notifyWarmed = (): void => {
  for (const fn of warmedListeners) fn();
};

const buildSession = (meta: SessionMeta, live: claude.LiveSession | undefined, ids: string[] = []): Session => {
  // Claude Code は、worktree に入ったセッションの会話ログを、その worktree のディレクトリへ移すことがある。覚えた場所に無ければ探し直す。
  if (!meta.transcriptPath || !claude.statOf(meta.transcriptPath)) {
    const found = claude.findTranscript(meta.id);
    if (found) {
      meta.transcriptPath = found;
      persist();
    }
  }
  // 読み残しの多い会話ログは裏で読み、読み終えるまでは読んだところまでの要約で組み立てる。
  const peeked = meta.transcriptPath ? claude.peekLog(meta.transcriptPath, false, notifyWarmed) : undefined;
  const log = peeked?.summary;
  const subs = meta.transcriptPath ? claude.readSubagents(meta.transcriptPath, (file) => claude.peekLog(file, true, notifyWarmed).summary) : [];
  // 読みかけの要約の最後の質問は、もう答えた古いものかもしれないので、読み終えてから拾う。
  if (peeked?.ready !== false) recordBgQuestion(meta, log, live);
  const name = displayName(meta, log);
  // アーカイブしたセッションの PR と課題は、gh と JIRA を呼びすぎないよう、覚えた後は読み直さない。
  const keep = meta.archived;
  const pr = cachedPr(meta.cwd, log?.branch, keep);
  const branches = [...(log?.branches ?? [])].reverse();
  // エージェントがチケットのタスクにした PR、Issue、JIRA の課題は、バッジにして、タスクの順に先頭へ並べる。
  const tickets = (meta.agentTasks ?? []).flatMap((t) => (t.ticket ? [t.ticket] : []));
  const ticketRank = (url: string): number => (tickets.includes(url) ? tickets.indexOf(url) : tickets.length);
  const badges = [...tickets, ...badgeUrls(meta, log)].flatMap((u) => badgeOf(u) ?? []);
  const shown = <T extends { url: string }>(items: T[]): T[] => {
    const hidden = new Set(meta.hiddenBadges);
    return [...new Map(items.map((x) => [x.url, x])).values()].filter((x) => !hidden.has(x.url)).sort((a, b) => ticketRank(a.url) - ticketRank(b.url));
  };
  const branchPrs = branches.flatMap((b) => cachedPr(meta.cwd, b, keep) ?? []);
  const prs = shown([...branchPrs, ...badges.flatMap((b) => (b.kind === 'pr' && badgePr(b.url, keep)) || [])]);
  const badgeJira = badges.flatMap((b) => (b.kind === 'jira' && jiraKeyOfUrl(new URL(b.url))) || []);
  const jiraKeys = new Set([...meta.jira, ...badgeJira, ...findJiraKeys([...branches, name, ...branchPrs.map((p) => p.title)])]);
  const background = claude.backgroundOf([...(log ? [log] : []), ...subs.map((s) => s.log)]).map((t) => toBgTask(t, live));
  const runningBg = new Set(background.filter((t) => t.status === 'running').map((t) => t.id));
  const repo = repoName(meta.cwd);
  const review = state.attention.find((a) => a.sessionId === meta.id && a.kind === 'review');
  const session: Session = {
    id: meta.id,
    name,
    theme: themeOf(meta),
    repo,
    cwd: meta.cwd,
    branch: log?.branch,
    // 休止したセッションは入力待ちのまま止めたので、入力待ちとして扱い、回答待ちの要対応も残す。
    status: live?.status ?? (meta.suspendedAt && !meta.archived ? 'idle' : stoppedStatus(meta.archived, log)),
    kind: meta.kind,
    stoppable: live?.kind === 'bg' || (!!live && live.pid === meta.printPid),
    remoteUrl: meta.remoteUrl,
    suspended: !live && !!meta.suspendedAt ? true : undefined,
    attachCommand: meta.kind === 'bg' && meta.jobId ? `claude attach ${meta.jobId}` : undefined,
    startedAt: meta.startedAt,
    updatedAt: Math.max(log?.lastActivityAt ?? 0, live?.updatedAt ?? 0, meta.firstSeen),
    lastPrompt: log?.lastPrompt?.slice(0, MAX_MESSAGE_CHARS),
    lastMessage: clipMessage(log?.lastMessage),
    lastMessageAt: log?.lastMessageAt,
    tasks: claude.readTasks(meta.id),
    subagents: subs.map((s) => toSubagent(s, !!live, runningBg)),
    background,
    pr,
    prs,
    prsPending: branches.some((b) => prPending(meta.cwd, b, keep)),
    jira: shown([...jiraKeys].map((key) => jiraIssue(key, keep))),
    slack: slackRefs(meta, log),
    related: relatedOf(meta, log, ids),
    authoredPrs: meta.authoredPrs,
    ownedPrs: meta.archived ? undefined : prs.filter((p) => owns(meta, p.url, state.sessions, state.prOwners)).map((p) => p.url),
    issues: shown(badges.flatMap((b) => (b.kind === 'issue' && badgeIssue(b.url, keep)) || [])),
    usage: buildUsage(meta.id, log, subs),
    archived: meta.archived,
    archiveWhenIdle: meta.archiveWhenIdle,
    movedTo: meta.movedTo,
    account: meta.account,
    parent: meta.parent,
    pinned: !!meta.pinned,
    workflow: workflowNameOf(meta.workflow),
    dangerous: !!meta.dangerous,
    acceptMessages: !meta.refuseMessages,
    sendMessages: !!meta.sendMessages,
    autoActions: autoActionOf(meta.id),
    links: meta.links ?? [],
    files: meta.files ?? [],
    proofFiles: meta.proofFiles ?? [],
    sharedDocs: meta.sharedDocs ?? [],
    docOrder: meta.docOrder ?? [],
    hiddenDocs: meta.hiddenDocs ?? [],
    docTitles: meta.docTitles ?? {},
    pinnedDocs: meta.pinnedDocs ?? [],
    terms: meta.terms ?? [],
    hiddenTerms: meta.hiddenTerms ?? [],
    bookmarks: meta.bookmarks ?? [],
    artifacts: [...(log?.artifacts.values() ?? [])],
    pendingMessages: state.outbox.filter((m) => m.sessionId === meta.id && !m.deliveredAt).length,
    queued: state.queue.filter((m) => m.sessionId === meta.id),
    awaitingReview: !!review,
    reviewRange: review?.range,
    branchViews: meta.branchViews,
    agentTasks: meta.agentTasks && viewTasks(meta, state.sessions),
  };
  // 概要の材料には画面に出す名前とテーマを渡すので、組み立てたセッションから作る。やり取りが無ければ作れない。
  // アーカイブしたセッションは数百件たまるので、作らない。
  const summarizable = !session.archived && !!(session.lastPrompt || session.lastMessage);
  const conversation = { ...session, firstPrompt: firstPromptOf(log) };
  if (summarizable) session.summary = peekSummary(conversation);
  // 質問や権限の確認に答えていないセッションと、発言の無いセッションは、人間を待っている。
  // スリープや通信の途切れで止まったセッションは、確認のダイアログへの人間の答えか、自動継続モードなら通信が戻るのを待っている。答えはダイアログで尋ねるので、要対応には出さない。
  if (session.status === 'idle' && !session.archived) {
    if (log?.offlineAt && meta.limitResumedAt !== log.offlineAt) {
      session.offline = true;
      session.waitingFor = 'event';
    } else session.waitingFor = !log?.lastMessage || state.attention.some((a) => a.sessionId === meta.id) ? 'human' : peekWaiting({ ...session, lastMessage: log.lastMessage });
  }
  // 人間を待っているセッションは開いて返答することが多いので、開いたらすぐ返答の候補を出せるよう、止まったときに裏で作り始める。
  if (session.waitingFor === 'human' && session.lastMessage) peekReplies(conversation);
  return session;
};

// 会話ログの場所が分からない終了済みセッションは、表示できる中身が無いので一覧から外れる。
const mtimeMs = (file: string | undefined): number => (file && claude.statOf(file)?.mtimeMs) || 0;

/** PR の要対応を返し、出さなかった要対応の id を settled に足す。 */
const prAttention = (s: Session, settled: Set<string>): Attention[] => {
  const pr = s.pr;
  if (!pr) return [];
  const items: Attention[] = [];
  const add = (suffix: string, active: boolean, title: string): void => {
    const id = `pr:${pr.url}:${suffix}`;
    if (!active) settled.add(id);
    else items.push({ id, kind: 'pr', sessionId: s.id, title, body: pr.title, url: pr.url, createdAt: s.updatedAt });
  };
  const open = pr.state === 'OPEN' && !s.archived;
  add('ci-failed', open && pr.checks.failed > 0, `PR #${pr.number} の CI が ${pr.checks.failed} 件失敗`);
  add('changes-requested', open && pr.review === 'CHANGES_REQUESTED', `PR #${pr.number} に変更要求`);
  return items;
};

export const deriveAttention = (sessions: Session[]): Attention[] => {
  const settled = new Set<string>();
  const items: Attention[] = state.attention.map((a) => (isAllowable(a.id) ? { ...a, allowable: true } : a));
  for (const s of sessions) {
    const meta = state.sessions[s.id];
    const waiting = state.attention.some((a) => a.sessionId === s.id);
    const unseen = (s.lastMessageAt ?? 0) > (meta?.replySeenAt ?? 0);
    // 実行中や待機中のセッションは、人間の回答を待っていないので知らせない。
    if (s.waitingFor === 'human' && s.lastMessage && unseen && !waiting) {
      items.push({ id: `reply:${s.id}`, kind: 'reply', sessionId: s.id, title: '回答待ち', body: s.lastMessage, createdAt: s.lastMessageAt ?? s.updatedAt });
    }
    items.push(...prAttention(s, settled));
  }
  for (const d of state.docs) {
    if (!d.seen) items.push({ id: `doc:${d.id}`, kind: 'doc', sessionId: d.sessionId, title: `資料: ${d.title}`, docId: d.id, createdAt: d.createdAt });
  }
  // 対応が済んだ状態に戻った PR の既読印を消し、次に失敗したときにまた知らせる。
  // 同じ PR を、アーカイブしたセッションや別の作業ツリーのセッションも持つ。どれかのセッションでまだ出すものの既読印は残す。
  const shown = new Set(items.map((a) => a.id));
  const dismissed = new Set(state.dismissed.filter((id) => shown.has(id) || !settled.has(id)));
  if (dismissed.size !== state.dismissed.length) {
    state.dismissed = [...dismissed];
    persist();
  }
  return items.filter((a) => !dismissed.has(a.id));
};

// 終わって日のたったセッションは 1000 件を超え、会話ログを毎回 stat すると混んだマシンではスナップショットの組み立てが詰まる。
// 外れたと分かったセッションは、しばらく stat し直さない。再開されれば live に載るので、すぐ一覧に戻る。
const ENDED_RECHECK_MS = 10 * 60_000;
const endedCheckedAt = new Map<string, number>();

const isRecent = (m: SessionMeta, live: Map<string, claude.LiveSession>, now: number): boolean => {
  if (live.has(m.id)) {
    endedCheckedAt.delete(m.id);
    return true;
  }
  const checkedAt = endedCheckedAt.get(m.id);
  if (checkedAt !== undefined && now - checkedAt < ENDED_RECHECK_MS) return false;
  const recent = now - mtimeMs(m.transcriptPath) < LISTED_AFTER_END_MS;
  if (recent) endedCheckedAt.delete(m.id);
  else endedCheckedAt.set(m.id, now);
  return recent;
};

// claude -p や Agent SDK からの実行は数が多く、人が追う対象ではない。ダッシュボードとやり取りしたものだけ出す。
// 一度も実行中の一覧に現れずフックだけで知ったセッションも、同じく短命な自動実行とみなす。
/** 一覧に出すセッション。ブックマークした発言のあるセッションは、ブックマークから開けるよう、日がたっても外さない。 */
const listedSessions = (live: Map<string, claude.LiveSession>, now: number): SessionMeta[] => {
  const referenced = new Set([...state.docs, ...state.attention, ...state.outbox].map((x) => x.sessionId));
  return Object.values(state.sessions).filter(
    (m) =>
      ((!!m.kind && m.entrypoint !== 'sdk-cli') || !!m.improver || !!m.learner || referenced.has(m.id)) &&
      (!!m.bookmarks?.length || isRecent(m, live, now)),
  );
};

/**
 * 一覧に出すセッションの会話ログを、区切って読むごとにほかの要求へ順番を譲りながら要約しておく。起動した直後に呼ぶ。
 * 要約の作り方を変えた後は、会話ログを頭から読み直す。スナップショットを組み立てるときにまとめて読むと、読み終えるまでサーバーが止まるため。
 */
export const warmLogs = async (): Promise<void> => {
  try {
    for (const m of listedSessions(claude.readLiveSessions(), Date.now())) {
      if (!m.transcriptPath) continue;
      await claude.warmLog(m.transcriptPath);
      await claude.warmSubagents(m.transcriptPath);
      // サブエージェントの説明のファイルも読んで覚え、最初のスナップショットで数百のファイルを開かないようにする。
      claude.readSubagents(m.transcriptPath);
    }
  } catch (e) {
    // 残りの会話ログは、スナップショットを組み立てるときに読む。
    console.error(`会話ログを要約できません: ${(e as Error).message}`);
  }
};

/**
 * 概要、候補、名前の材料。画面に出している名前とテーマを渡すため、スナップショットと同じ組み立て方で作る。
 * スナップショット全体を組み立てるとすべてのセッションのファイルを読むので、このセッションだけを組み立てる。
 * 作業の全体が分かるよう、最初の依頼も会話ログから読んで渡す。やり取りが無ければ作れない。
 */
export const conversationOf = (id: string): Conversation | undefined => {
  const meta = state.sessions[id];
  if (!meta) return undefined;
  const s = buildSession(meta, claude.readLiveSessions().get(id));
  if (!s.lastPrompt && !s.lastMessage) return undefined;
  return { ...s, firstPrompt: firstPromptOf(meta.transcriptPath ? claude.summarizeLog(meta.transcriptPath) : undefined) };
};

/** 一覧に出ているアーカイブしていないセッションのテーマ。画面と同じく前後の空白を除く。 */
export const activeThemes = (exceptId: string): string[] => {
  const sessions = listedSessions(claude.readLiveSessions(), Date.now()).filter((m) => !m.archived && m.id !== exceptId);
  return [...new Set(sessions.map((m) => themeOf(m).trim()))];
};

/** 一覧に出ているセッションを、スナップショットと同じ形で返す。スナップショットと違い、状態の記録やタイムラインは変えない。 */
export const listedSessionViews = (): Session[] => {
  const live = claude.readLiveSessions();
  const listed = listedSessions(live, Date.now());
  const ids = listed.map((m) => m.id);
  return listed.map((m) => buildSession(m, live.get(m.id), ids));
};

export const buildSnapshot = (): Snapshot => {
  const now = Date.now();
  const live = claude.readLiveSessions();
  // ダッシュボードが補助に動かす claude -p は、一覧に出さないので、状態に記録しない。
  for (const l of live.values()) if (!isHelperSession(l.sessionId)) rememberLive(ensureSession(l.sessionId, l.cwd), l);
  const listed = listedSessions(live, now);
  const ids = listed.map((m) => m.id);
  const sessions = listed.map((m) => buildSession(m, live.get(m.id), ids));
  // 画面はテーマの前後の空白を除いてまとめるので、並べ替えた順と突き合わせられるよう、ここでも除く。
  const themes = arrangeThemes([...new Set(sessions.flatMap((s) => [s.theme.trim(), s.repo]))], state.themeOrder);
  const attention = deriveAttention(sessions);
  noteTimeline((state.timeline ??= { sessions: {}, asking: {} }), sessions, attention, now);
  return {
    now,
    sessions,
    attention,
    docs: state.docs.map(({ content: _content, ...meta }) => meta).reverse(),
    outbox: state.outbox,
    rateLimits: currentRateLimits(now),
    accountRateLimits: accountRateLimits(),
    themes,
    sessionOrder: state.sessionOrder,
    improve: improveState(),
    workflows: workflowState(),
    autoContinue: !!state.autoContinue,
    prReviewNotify: state.prReviewNotify !== false,
    agentPriority: state.agentPriority ?? 'normal',
    cacheMinutes: state.cacheMinutes ?? DEFAULT_CACHE_MINUTES,
    autoSuspend: { enabled: state.autoSuspend !== false, minutes: state.autoSuspendMinutes ?? DEFAULT_SUSPEND_MINUTES },
    auth: authRequests(),
    claudeLogin: claudeLoginState(),
    jiraRefreshedAt: jiraRefreshedAt(),
    cacheVersion: cacheVersion(),
    jiraBase: jiraBase(),
    notion: notionEnabled(),
    jev: hasJev(),
    accounts: accountNames(),
    proofCommentedAt,
    assets: { js: mtimeMs(path.join(PUBLIC_DIR, 'app.js')), css: mtimeMs(path.join(PUBLIC_DIR, 'style.css')) },
    // 一覧に出さない古いセッションも、Claude Code の一覧に残るので入れる。会話ログは読まずに名前を付ける。
    trash: Object.values(state.sessions).flatMap((m) => {
      const kept = trashOf(m);
      return kept ? [{ id: m.id, name: displayName(m, undefined), ...kept, error: m.discardError }] : [];
    }),
    dashboards: state.dashboards,
  };
};

const noop = (): void => {};

/**
 * タイムラインのウィジェットの行。状態と質問はスナップショットごとの記録から、チャットの指示と compact は会話ログから読む。
 * 会話ログは覚えた要約を読み、まだ読んでいない大きなログは裏で読ませて、読み終えたものから出す。
 */
export const timelineRows = (now = Date.now()): TimelineRow[] => {
  const cutoff = now - TIMELINE_KEEP_MS;
  return Object.entries(state.timeline?.sessions ?? {}).flatMap(([id, r]) => {
    const meta = state.sessions[id];
    if (!meta) return [];
    const log = meta.transcriptPath ? claude.peekLog(meta.transcriptPath, false, noop).summary : undefined;
    const said = (log?.texts ?? []).flatMap((e): TimelineRow['events'] => (e.kind === 'prompt' && e.at && e.at >= cutoff ? [[e.at, promptKind(e.text)]] : []));
    return [{ id, name: displayName(meta, log), archived: meta.archived, states: r.states, events: [...said, ...r.events].sort((a, b) => a[0] - b[0]) }];
  });
};

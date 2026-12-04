// ダッシュボード自身が持つ状態。セッションのテーマ付けと、人間と Claude の間でやり取りした内容を保存する。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { type AgentPriority, type AgentTask, type AskedQuestion, type Bookmark, type BranchView, type Dashboards, type DiffRange, type DocFormat, MEDIA_TYPES, type BurstKind, type OutboxMessage, type PrThreadNote, type QueuedMessage, type RatePoint, type SavedDoc, type SavedFile, type SavedLink, type SavedProof, type SavedTerm } from '../shared/types.ts';
import type { TimelineLog } from './timeline.ts';

// 利用者ごとのデータはツールのリポジトリと分けてホームに置く。テストでは一時ディレクトリに向けて、実際の状態に触れないようにする。
export const DATA_DIR = process.env.DURUN_DASHBOARD_DATA_DIR ?? path.join(os.homedir(), '.durun-dashboard');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const SAVE_DELAY_MS = 200;
const KEEP_DELIVERED = 200;

export type SessionMeta = {
  id: string;
  cwd: string;
  /** エージェントが MCP の create_tasks で登録したタスク。 */
  agentTasks?: AgentTask[];
  /** agentTasks に最後に振った id。消したタスクの id を使い直さない。 */
  agentTaskSeq?: number;
  /** 親セッションから任されたタスクの id。agentTasks の中にある。 */
  rootTask?: string;
  transcriptPath?: string;
  theme?: string;
  title?: string;
  jira: string[];
  archived: boolean;
  /** 人間が作業中にアーカイブした。入力待ちか停止になったら、アーカイブする */
  archiveWhenIdle?: boolean;
  /** start_session でこのセッションを起動した親のセッションの id。人間が親を別のテーマへ移すと、このセッションも移る */
  parent?: string;
  /** ダッシュボードが追加アカウントで起動した。無ければプライマリアカウントで動く */
  account?: string;
  /** ダッシュボードが起動するときに --settings で渡した、このセッションだけの settings のファイル。アカウントを切り替えるときに env を書き換える */
  settingsFile?: string;
  /** 会話を引き継いだ複製のセッションの id。設定とやり取りは複製へ移してあり、このセッションはアーカイブしてある */
  movedTo?: string;
  /** アーカイブしたが、Claude Code の一覧から消せなかった理由。作業ツリーに人間の手当てが要るものが残る理由ならゴミ箱に入れ、ほかの理由なら後で消し直す */
  removeError?: string;
  /** ゴミ箱から消そうとして、作業ツリーを消せなかった理由 */
  discardError?: string;
  /** 人間がピン留めした */
  pinned?: boolean;
  /** 人間がデンジャラスモードにした。権限の確認を、サブエージェントや claude -p の分も含めて、尋ねずに許可する。 */
  dangerous?: boolean;
  /** 人間が、ほかのセッションから send_to_session で受け取らないようにした。無ければ受け取る。 */
  refuseMessages?: boolean;
  /** 人間が、このセッションから send_to_session で送ってよいとした。無ければ送れない。 */
  sendMessages?: boolean;
  /** 人間がセッションのウィジェットでバッジに登録した、PR、Issue、JIRA の課題の URL */
  badges?: string[];
  /** 人間が外したバッジの URL。ブランチ、set_task、人間の依頼から見つけたものも、ここにあれば出さない */
  hiddenBadges?: string[];
  /** 人間が「スレッド」のウィジェットに足した Slack の参照（URL、チャンネルの ID、# で始めたチャンネルの名前） */
  slack?: string[];
  /** 人間が「スレッド」のウィジェットで閉じた Slack の参照の鍵（slackKeyOf）。チャットに出たリンクも、ここにあれば出さない */
  hiddenSlack?: string[];
  /** create_pr でこのセッションが作った PR の URL */
  authoredPrs?: string[];
  /** 人間が登録した関連セッションの id */
  related?: string[];
  /** 人間が外した関連セッションの id。チャットに出た id も、ここにあれば出さない */
  hiddenRelated?: string[];
  /** 人間が資料に足したリンク */
  links?: SavedLink[];
  /** 人間がエクスプローラーから資料に足したファイル */
  files?: SavedFile[];
  /** Claude が MCP の proofread で校正した、文章校正アプリのファイル */
  proofFiles?: SavedProof[];
  /** 人間がほかのセッションの資料から足した present の資料 */
  sharedDocs?: SavedDoc[];
  /** 人間が資料のウィジェットで並べ替えた順と、外した資料。present の資料は id、リンクは URL で持つ */
  docOrder?: string[];
  hiddenDocs?: string[];
  /** 人間が資料のウィジェットで付け直した題名。キーは docOrder と同じ */
  docTitles?: Record<string, string>;
  /** 人間が資料のウィジェットでピン留めした資料。キーは docOrder と同じ */
  pinnedDocs?: string[];
  /** 人間が用語集に足した語 */
  terms?: SavedTerm[];
  /** 人間が用語集から外した語。termKey の形で持ち、やり取りから拾い直しても出さない */
  hiddenTerms?: string[];
  /** 人間がチャットでブックマークした発言 */
  bookmarks?: Bookmark[];
  firstSeen: number;
  /** この時刻までの Claude の発言は人間が確認済み */
  replySeenAt: number;
  /** Claude が show_branches で並べた、コードの表示の選択肢 */
  branchViews?: BranchView[];
  // 以下は生きていたときの情報。終了後も一覧に名前やリンクを出すために残す。
  name?: string;
  kind?: string;
  entrypoint?: string;
  remoteUrl?: string;
  jobId?: string;
  startedAt?: number;
  /** 改善要望を実装するためにダッシュボードが起動したセッション */
  improver?: boolean;
  /** 学習アプリが提案を作らせるために起動したセッション */
  learner?: boolean;
  /** このセッションを起動したワークフローの id */
  workflow?: string;
  /** 巻き戻して送ったターンを動かす claude -p の pid。端末のセッションと同じに見えるが、ダッシュボードが起動したものなので止められる。 */
  printPid?: number;
  /** 使用制限か通信の途切れで止まったのを続けさせたか、続けないと人間が答えたときの、止まった時刻。同じもので 2 度続けさせず、2 度尋ねないために残す。 */
  limitResumedAt?: number;
  /** セッション自動休止で止めた時刻。再開したら消す。 */
  suspendedAt?: number;
};

export type StoredAttention = {
  id: string;
  kind: 'ask' | 'review' | 'command' | 'permission' | 'question';
  sessionId: string;
  title: string;
  body?: string;
  options?: string[];
  descriptions?: string[];
  questions?: AskedQuestion[];
  /** 権限の確認では Claude Code が使おうとしているツールの入力、コマンドの実行の依頼では実行するコマンド */
  detail?: string;
  /** レビュー依頼で、Claude が見てほしいコミットの範囲 */
  range?: DiffRange;
  createdAt: number;
};

export type StoredDoc = {
  id: string;
  sessionId: string;
  title: string;
  format: DocFormat;
  path?: string;
  content?: string;
  createdAt: number;
  seen: boolean;
};

/**
 * ワークフローに移す前の、改善要望の自動実装の設定。起動したときにワークフローの定義へ移す。
 * run は移したときに動いていたウェーブで、終わるまでワークフローに次のウェーブを始めさせない。
 */
export type LegacyImprove = { enabled?: boolean; model?: string; effort?: string; run?: { sessionId: string; pid: number } };

/**
 * 改善要望のトリガーで渡したウェーブ。items は渡した要望。
 * stalled は待機している理由で、unmarked は「対応した要望:」を書かずに止まったこと、nothing-done は対応を終えた要望が無かったこと。
 */
export type FeedbackWave = { items: string[]; sessionId?: string; stalled?: 'unmarked' | 'nothing-done' };

/**
 * ワークフローの動き。queue はまだセッションに渡していないイベントの本文。sessionId は continue で引き継いでいるセッション。
 * seenPrs は、既に動いたレビュー依頼の PR の URL。無ければまだ一度も読んでおらず、そのとき届いている依頼では動かない。
 * seenMentions と seenJira は、既に動いた Slack と JIRA のメンションのリンク。seenPrs と同じく、初めて読んだときに届いていたものでは動かない。
 * seenThreads は、スレッドのトリガーの url ごとに、既に読んだ最後の投稿の ts。
 * bursts は、まとめて渡すために待たせているイベントの本文と、最後に届いた時刻。トリガーの種類ごとに持つ。
 * feedback は、改善要望のトリガーで最後に渡したウェーブ。
 */
export type WorkflowRun = { queue: string[]; sessionId?: string; lastRunAt?: number; seenPrs?: string[]; seenMentions?: string[]; seenJira?: string[]; seenThreads?: Record<string, string>; bursts?: Partial<Record<BurstKind, { texts: string[]; lastAt: number }>>; feedback?: FeedbackWave; error?: string };

/** ダッシュボード自身で起きた想定外のエラー。同じエラーは 1 件にまとめて数える。item は起票した改善要望のファイル名。 */
export type ErrorRecord = {
  source: 'server' | 'client';
  message: string;
  stack?: string;
  /** サーバーなら API の経路、画面なら URL */
  where?: string;
  /** 遅い処理なら、かかった時間の最長（ミリ秒） */
  slowestMs?: number;
  /** 最長だった回のサーバーの、直近 1 分の load average。測れない OS では無い */
  slowestLoad?: number;
  count: number;
  firstAt: number;
  lastAt: number;
  /** 起票した回数 */
  filed: number;
  item?: string;
};

/** 今の枠の使用率の推移。resetsAt は枠の終わり（epoch ミリ秒）で、変わったら新しい枠なので点を捨てる。 */
export type RateWindows = { fiveHour?: RateWindow; sevenDay?: RateWindow };
export type RateWindow = { resetsAt: number; points: RatePoint[] };

type State = {
  sessions: Record<string, SessionMeta>;
  attention: StoredAttention[];
  // ponytail: 資料は削除しないので溜まり続ける。重くなったら古いものを消す。
  docs: StoredDoc[];
  outbox: OutboxMessage[];
  /** 人間が「キュー」で保留したメッセージ。送ったら outbox に移す。 */
  queue: QueuedMessage[];
  /** 既読にした派生の要対応（PR の状態など）の id */
  dismissed: string[];
  /** ワークフローに移す前の改善要望の自動実装。 */
  improve?: LegacyImprove;
  /** 自動継続モード。スリープや通信の途切れで止まったセッションを、人間に尋ねずに続けさせる。Claude のログインが切れて止まったセッションも、ログインが戻ったら続けさせる。 */
  autoContinue?: boolean;
  /** エージェントのプロセスの優先度。無ければ通常。 */
  agentPriority?: AgentPriority;
  /** セッション自動休止。入力待ちのまま動かないバックグラウンドのセッションを止める。無ければ入れる。 */
  autoSuspend?: boolean;
  /** セッション自動休止までの分。無ければ DEFAULT_SUSPEND_MINUTES。 */
  autoSuspendMinutes?: number;
  /** 外部の値のキャッシュの生存期間（分）。これより短い間隔では読み直さない。無ければ DEFAULT_CACHE_MINUTES。 */
  cacheMinutes?: number;
  /** 人間が画面で決めた PR の担当セッション。PR の URL からセッションの id、空文字なら担当なし。 */
  prOwners?: Record<string, string>;
  /** 担当へ知らせた PR のレビュー。since は見張りを始めた時刻で、それより前のレビューは知らせない。seen は開いた PR ごとの知らせたレビューの id。 */
  prReviews?: { since: number; seen: Record<string, string[]> };
  /** 担当 PR に付いたレビューを担当セッションへ知らせるか。無ければ知らせる。 */
  prReviewNotify?: boolean;
  /** ムービーメーカーで最近開いたプロジェクトのフォルダー。新しい順。 */
  mmRecentProjects?: string[];
  /**
   * 学習。digestedAt は learn_digest で前回人間の発言を集めた時刻。
   * scheduled と runs は、学習アプリが自分で学習していたころの設定と記録で、起動したときにワークフローへ移す。
   */
  learn?: { digestedAt?: number; scheduled?: boolean; runs?: { at: number }[] };
  /** タイムラインのウィジェットに描く、状態の移り変わりと質問の記録。 */
  timeline?: TimelineLog;
  /** ワークフローごとの動き。定義はワークフローのフォルダーにある。 */
  workflowRuns?: Record<string, WorkflowRun>;
  /** ワークフローの時刻のトリガーを最後に確かめた時刻。これより後に過ぎた時刻で動かす。 */
  workflowCheckedAt?: number;
  /** 人間がダッシュボードから Claude にログインし直した時刻。これより前にログインが切れて止まったセッションは、もうログインを尋ねない。 */
  claudeLoginAt?: number;
  /** エラーをまとめる鍵ごとの記録 */
  errors: Record<string, ErrorRecord>;
  /** PR のレビュースレッドに添えた分析。古いものから消す。 */
  prNotes: Record<string, PrThreadNote>;
  /** 人間がホームで並べ替えたセッションの順 */
  sessionOrder: string[];
  /** ホームのダッシュボードの一覧と配置。人間がまだ一度も保存していなければ無い */
  dashboards?: Dashboards;
  /** 人間がホームで並べ替えたテーマの順 */
  themeOrder: string[];
  /** 5 時間と 7 日の使用制限それぞれの、今の枠の使用率の推移 */
  rateWindows: RateWindows;
  /** rateWindows を記録したプライマリアカウントの accountUuid */
  rateAccount?: string;
  /** プライマリアカウントを切り替えたときにしまった、ほかのアカウントの推移。accountUuid ごと */
  otherRateWindows?: Record<string, RateWindows>;
};

const empty = (): State => ({ sessions: {}, attention: [], docs: [], outbox: [], queue: [], dismissed: [], errors: {}, prNotes: {}, sessionOrder: [], themeOrder: [], rateWindows: {} });

const DOCS_DIR = path.resolve(DATA_DIR, 'docs');
// 画像と動画の資料はファイルを指すだけで、本文を書かない。
const DOC_EXT: Record<DocFormat, string> = { markdown: '.md', html: '.html', mermaid: '.mmd', svg: '.svg', text: '.txt', image: '', video: '' };

/** 資料の本文をファイルに書き、その絶対パスを返す。資料を添付されたメッセージを受け取った Claude が、そのパスから本文を読めるようにするため。 */
export const writeDocFile = (id: string, format: DocFormat, content: string): string => {
  const file = path.join(DOCS_DIR, `${id}${DOC_EXT[format]}`);
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};

/** 資料の形式を、ファイルの拡張子から決める。 */
export const inferFormat = (file: string | undefined): DocFormat => {
  const ext = file ? path.extname(file).toLowerCase() : '';
  const media = MEDIA_TYPES[ext];
  if (media) return media.startsWith('video/') ? 'video' : 'image';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.mmd' || ext === '.mermaid') return 'mermaid';
  if (ext === '.svg') return 'svg';
  if (ext === '.md' || ext === '.markdown' || !ext) return 'markdown';
  return 'text';
};

// 壊れたファイルを空の状態で上書きしないよう、読めないときは起動を止める。
// 本文を state.json に持つ資料は、本文をファイルに書き出し、そのファイルを指す資料にする。
const load = (): State => {
  if (!fs.existsSync(STATE_FILE)) return empty();
  const loaded: State = { ...empty(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
  for (const doc of loaded.docs) {
    if (doc.path || doc.content === undefined) continue;
    doc.path = writeDocFile(doc.id, doc.format, doc.content);
    delete doc.content;
  }
  return loaded;
};

export const state = load();

const listeners = new Set<() => void>();
let saveTimer: NodeJS.Timeout | undefined;

export const save = (): void => {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const delivered = state.outbox.filter((m) => m.deliveredAt);
  if (delivered.length > KEEP_DELIVERED) {
    const drop = new Set(delivered.slice(0, delivered.length - KEEP_DELIVERED));
    state.outbox = state.outbox.filter((m) => !drop.has(m));
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
};

/** 表示に関わる情報が変わったことを知らせる。 */
export const changed = (): void => {
  for (const fn of listeners) fn();
};

/** 画面の更新を伴わない変更を保存する。 */
export const persist = (): void => {
  saveTimer ??= setTimeout(save, SAVE_DELAY_MS);
};

/** 状態を変えたら呼ぶ。保存を予約し、画面の更新を促す。 */
export const touch = (): void => {
  persist();
  changed();
};

export const onChange = (fn: () => void): void => {
  listeners.add(fn);
};

export const newId = (): string => randomUUID().slice(0, 8);

/**
 * 人間がセッションに付けた設定と、やり取りした内容を、会話を引き継いだ複製のセッションへ移す。元のセッションはアーカイブする。
 * Claude Code は、モデルと effort を変えるときや、再開を頼んだ会話をそのまま続けられないときに、複製を別の id で起動するので使う。
 */
export const moveSession = (from: string, to: string): void => {
  const old = state.sessions[from];
  if (!old || from === to) return;
  const { parent, account, settingsFile, agentTasks, agentTaskSeq, rootTask, theme, title, jira, pinned, dangerous, refuseMessages, sendMessages, badges, hiddenBadges, slack, hiddenSlack, related, hiddenRelated, authoredPrs, links, files, proofFiles, sharedDocs, docOrder, hiddenDocs, docTitles, pinnedDocs, terms, hiddenTerms, bookmarks, replySeenAt, branchViews } = old;
  Object.assign(ensureSession(to, old.cwd), { parent, account, settingsFile, agentTasks, agentTaskSeq, rootTask, theme, title, jira, pinned, dangerous, refuseMessages, sendMessages, badges, hiddenBadges, slack, hiddenSlack, related, hiddenRelated, authoredPrs, links, files, proofFiles, sharedDocs, docOrder, hiddenDocs, docTitles, pinnedDocs, terms, hiddenTerms, bookmarks, replySeenAt, branchViews });
  Object.assign(old, { archived: true, movedTo: to, pinned: undefined, dangerous: undefined, bookmarks: undefined, jobId: undefined });
  for (const items of [state.attention, state.docs, state.outbox]) {
    for (const item of items) if (item.sessionId === from) item.sessionId = to;
  }
  state.sessionOrder = state.sessionOrder.map((id) => (id === from ? to : id));
  for (const meta of Object.values(state.sessions)) if (meta.parent === from) meta.parent = to;
  touch();
};

export const ensureSession = (id: string, cwd: string): SessionMeta => {
  const existing = state.sessions[id];
  if (existing) return existing;
  const meta: SessionMeta = { id, cwd, jira: [], archived: false, firstSeen: Date.now(), replySeenAt: 0 };
  state.sessions[id] = meta;
  persist();
  return meta;
};

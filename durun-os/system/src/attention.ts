// 会話の状態から、葉の印と OS へ出す知らせを決める。素の TS で書き、メインが会話の一覧と木と OS の窓のフォーカスを渡す。
// 知らせの出どころは会話の持ち主（サーバー）で、葉は休んでいても開いていなくてもよい（端末のベルと Slack の通知と同じ向き）。
import type { AttentionItem, AttentionKind, AttentionList, Conversation, ConversationId, Intent, ReviewRequest } from '@durun-os/sdk';
import { activeWorkspace, frontLeaves } from './layout.ts';
import { CONVERSATION_APP, outerOf, parentOf, showsConversation, subtreeIds, workspaceOf } from './tree.ts';
import type { FreeProps, LayoutAction, LayoutDoc } from './types.ts';

/** 葉の印。state は今の様子、alert は知らせたのにまだ見ていないこと（Windows の FlashWindowEx の FLASHW_TIMERNOFG と同じく、見るまで残す）。 */
export type LeafMark = { state?: 'working' | 'waiting'; alert?: boolean };
export type Marks = Record<string, LeafMark>;
export type Notice = { conversation: ConversationId; kind: AttentionKind; title: string; body: string };
/** OS の通知を出す条件。unseen は見ていない会話だけ、always はいつも、off は出さない。 */
export type NotifyMode = 'unseen' | 'always' | 'off';
/** ホストがタスクバーの重ねるアイコン・進捗・点滅に使う数。needs は答え待ちか見ていない知らせのある会話の数（Dock のバッジの数）。 */
export type AttentionSummary = { working: number; waiting: number; alert: number; needs: number };
/** 画面に配る値。list は要対応の会話と作業中の会話で、葉が無い会話も入る。 */
export type AttentionView = { marks: Marks; list: AttentionList };
export const emptyAttention = (): AttentionView => ({ marks: {}, list: { needs: [], working: [] } });

export { CONVERSATION_APP };
/** 会話の差分を見せるアプリ。target は会話と同じく会話の id。 */
export const REVIEW_APP = 'review';
/** 要対応を並べるアプリ。タスクバーの件数から開く先。 */
export const INBOX_APP = 'inbox';

/** 要対応に数えるものの名前。種類を足すと、ここに書くまで型検査が落ちる。 */
const NEED_NAMES: Record<AttentionKind, string> = { waiting: '答え待ち', undelivered: '送信の失敗', failed: 'エラー', review: 'レビューの依頼', done: '見ていない返答' };

/** 要対応の件数が何の数かの説明。 */
export const needsHelp = (): string => `${Object.values(NEED_NAMES).join('、')}のある会話の数`;

export const conversationIntent = (c: Pick<Conversation, 'id' | 'context'>): Intent => ({ action: 'view', type: CONVERSATION_APP, target: c.id, ...(c.context ? { context: c.context } : {}) });

export const reviewIntent = (c: Pick<Conversation, 'id' | 'context'>): Intent => ({ ...conversationIntent(c), type: REVIEW_APP });

/** その会話を出している葉。返答を読み、確認に答えられる会話のアプリの葉だけで、同じ会話を指す「差分」の葉は入らない。 */
export const leavesShowing = (doc: LayoutDoc, id: ConversationId): string[] =>
  Object.values(doc.nodes).flatMap((n) => (showsConversation(n, id) ? [n.id] : []));

/** 待っているものの鍵。見るだけの会話は pending を持たないので、状態の waiting を 1 つの鍵にする。 */
const answerKeys = (c: Conversation): string[] => (c.pending.length ? c.pending.map((p) => p.id) : c.state === 'waiting' ? ['waiting'] : []);

/** 身元の違いも、人間が確かめるまで送信が止まるので、答え待ちに数える。会話が止まっていても残る。別の身元が届いたら、もう一度知らせる。 */
const waitingKeys = (c: Conversation): string[] => {
  const seen = c.unverifiedIdentity;
  return [...answerKeys(c), ...(seen ? [`identity ${seen.email ?? ''} ${seen.organization ?? ''}`] : [])];
};

/** 前の様子に無い、届かなかった送信があるか。 */
const lostNewly = (prev: Conversation, next: Conversation): boolean => {
  const before = new Set(prev.undelivered?.map((u) => u.clientId));
  return !!next.undelivered?.some((u) => !before.has(u.clientId));
};

const isBusy = (c: Conversation): boolean => c.state === 'working' || c.state === 'waiting';

export const stateMark = (c: Conversation): LeafMark['state'] => (waitingKeys(c).length ? 'waiting' : c.state === 'working' || c.state === 'starting' ? 'working' : undefined);

/** 前の様子から次の様子へ移ったときに出す知らせ。初めて見た会話は、今の様子を覚えるだけにする。 */
export const noticeOf = (prev: Conversation | undefined, next: Conversation): AttentionKind | undefined => {
  if (!prev) return undefined;
  const before = new Set(waitingKeys(prev));
  if (waitingKeys(next).some((k) => !before.has(k))) return 'waiting';
  if (lostNewly(prev, next)) return 'undelivered';
  if (isBusy(prev) && next.state === 'idle') return 'done';
  if (isBusy(prev) && next.state === 'failed') return 'failed';
  return undefined;
};

const BODY_LIMIT = 80;
const short = (s: string): string => (s.length > BODY_LIMIT ? `${s.slice(0, BODY_LIMIT - 1)}…` : s);

export const noticeText = (c: Conversation, kind: AttentionKind, review?: Pick<ReviewRequest, 'summary'>): { title: string; body: string } => {
  const title = c.title || c.cwd.split(/[\\/]/).filter(Boolean).at(-1) || '会話';
  if (kind === 'done') return { title, body: '返答が終わりました' };
  if (kind === 'failed') return { title, body: 'エラーで止まりました' };
  if (kind === 'undelivered') return { title, body: `${short((c.undelivered?.at(-1)?.reason ?? '').replace(/\s+/g, ' '))}（発言が届きませんでした）` };
  if (kind === 'review') return { title, body: `${short((review?.summary ?? '').replace(/\s+/g, ' '))}（レビューの依頼）` };
  const p = c.pending.at(-1);
  if (p?.kind === 'permission') return { title, body: short(`${p.tool} の許可を待っています`) };
  if (p?.kind === 'question') return { title, body: short(p.questions[0]?.question ?? '質問の答えを待っています') };
  if (c.unverifiedIdentity && c.state !== 'waiting') return { title, body: 'アカウントの確認待ち' };
  return { title, body: '答えを待っています' };
};

/**
 * 葉を見える所へ出す操作。デスクトップを移り、タブを選び、自由配置の枠を手前に出す（最小化なら戻る）。
 * 別の枠が最大化していれば戻す。外の窓の葉なら、その窓の id を添え、OS の窓を前に出すのはホストに任せる。
 */
export const revealLeaf = (doc: LayoutDoc, leaf: string): { actions: LayoutAction[]; outer?: string } => {
  const actions: LayoutAction[] = [];
  const ws = workspaceOf(doc, leaf);
  if (ws && ws !== activeWorkspace(doc).id) actions.push({ type: 'ws/switch', id: ws });
  for (let child = leaf, p = parentOf(doc, leaf); p; child = p.id, p = parentOf(doc, p.id)) {
    if (p.layout === 'tabs') actions.push({ type: 'activeTab', parent: p.id, child });
    if (p.layout !== 'free') continue;
    const props = p.props as FreeProps;
    if (props.maximized && props.maximized !== child) actions.push({ type: 'maximize', parent: p.id, child: props.maximized, on: false });
    actions.push({ type: 'raise', parent: p.id, child });
  }
  const outer = outerOf(doc, leaf);
  return outer ? { actions, outer } : { actions };
};

/** 枠やタスクバーのボタンの印。中の葉の印を合わせ、答え待ちを作業中より先に出す。 */
export const markUnder = (doc: LayoutDoc, id: string, marks: Marks): LeafMark | undefined => {
  const found = subtreeIds(doc, id).flatMap((k) => (marks[k] ? [marks[k]] : []));
  if (!found.length) return undefined;
  const state = found.some((m) => m.state === 'waiting') ? 'waiting' : found.some((m) => m.state === 'working') ? 'working' : undefined;
  const alert = found.some((m) => m.alert);
  return { ...(state ? { state } : {}), ...(alert ? { alert } : {}) };
};

/** 葉を持つ外の窓。ホストはこれで、葉を載せている OS の窓を選ぶ。 */
export const outerOfLeaf = outerOf;

/** 見えている葉を先に、無ければどれか 1 つ。 */
const nearest = (doc: LayoutDoc, leaves: string[]): string | undefined => {
  const front = frontLeaves(doc);
  return leaves.find((l) => front.includes(l)) ?? leaves[0];
};

/** 知らせから飛ぶ先の葉。 */
export const targetLeaf = (doc: LayoutDoc, id: ConversationId): string | undefined => nearest(doc, leavesShowing(doc, id));

/** その会話の差分を出している葉。 */
const reviewLeaves = (doc: LayoutDoc, id: ConversationId): string[] =>
  Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && n.app === REVIEW_APP && n.intent.target === id ? [n.id] : []));

/** 頼まれたレビューから飛ぶ先の、その会話の差分の葉。 */
export const reviewLeaf = (doc: LayoutDoc, id: ConversationId): string | undefined => nearest(doc, reviewLeaves(doc, id));

/** タスクバーの件数から飛ぶ先の、要対応の葉。 */
export const inboxLeaf = (doc: LayoutDoc): string | undefined => nearest(doc, Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && n.app === INBOX_APP ? [n.id] : [])));

const INBOX_SIZE = { width: 640, height: 360 };
const INBOX_MARGIN = 16;

/** 要対応の葉を新しく開く操作。右下に置き、そこから飛んで開く会話の窓（左上）に隠れないようにする（Windows のアクション センターと同じ側）。 */
export const openInboxAction = (doc: LayoutDoc): LayoutAction => {
  const { rootId } = activeWorkspace(doc);
  const root = doc.nodes[rootId];
  const area = root?.kind === 'container' && root.layout === 'free' ? (root.props as FreeProps).area : undefined;
  const from = (size: number, all: number | undefined): number => Math.max(INBOX_MARGIN, (all ?? 0) - size - INBOX_MARGIN);
  const rect = { ...INBOX_SIZE, x: from(INBOX_SIZE.width, area?.width), y: from(INBOX_SIZE.height, area?.height) };
  return { type: 'open', app: INBOX_APP, intent: { action: 'view', type: INBOX_APP }, to: { kind: 'float', parent: rootId, rect } };
};

/** 引き継いだ前の会話。仕事は次の会話へ移っているので、要対応に数えない。 */
const handedOver = (convs: Iterable<Conversation>): Set<ConversationId> => new Set([...convs].flatMap((c) => (c.origin?.kind === 'handover' ? [c.origin.conversation] : [])));

type Options = {
  notify: (n: Notice) => void;
  publish: (view: AttentionView, summary: AttentionSummary) => void;
};

/**
 * 会話の一覧と木と「人間が見ている葉」から、印と知らせを決める。
 * 頼まれたレビューは、見ても残し、答えるか取り消されるまで要対応に数える。届かなかった送信も、送り直すか消すまで数える。
 * 1 つの会話に重なれば、答え待ち、届かなかった送信、エラー、レビューの順で出す。
 * アーカイブとゴミ箱の会話と、引き継いだ前の会話は、葉があっても数えない。
 * 持つセッションは葉が無くても知らせる。見るだけのセッションは葉を開いているときだけ知らせる（端末が自分でベルを鳴らすため）。
 */
export const createAttention = (opts: Options) => {
  let convs = new Map<ConversationId, Conversation>();
  let replaced = new Set<ConversationId>();
  /** byReview は、レビューの頼みとして知らせたもの。差分の葉を見れば用が足りる。 */
  const alerts = new Map<ConversationId, { kind: AttentionKind; at: number; byReview: boolean }>();
  let reviews = new Map<ConversationId, ReviewRequest>();
  let reviewsLoaded = false;
  /** このターンでレビューの頼みを知らせた会話。続くターンの終わりは、同じことを 2 度知らせないために OS の通知を出さない。 */
  const askedInTurn = new Set<ConversationId>();
  let doc: LayoutDoc | undefined;
  let looking: (leaf: string) => boolean = () => false;
  let mode: NotifyMode = 'unseen';
  let last = '';

  const relevant = (c: Conversation): boolean => !c.place && !replaced.has(c.id) && (c.ownership === 'owned' || (!!doc && leavesShowing(doc, c.id).length > 0));
  const seen = (id: ConversationId, byReview: boolean): boolean => !!doc && [...leavesShowing(doc, id), ...(byReview ? reviewLeaves(doc, id) : [])].some(looking);

  const kindOf = (c: Conversation): AttentionKind | undefined => {
    const told = alerts.get(c.id)?.kind;
    if (stateMark(c) === 'waiting') return 'waiting';
    if (c.undelivered?.length) return 'undelivered';
    if (told === 'failed') return told;
    return reviews.has(c.id) ? 'review' : told;
  };

  const tell = (c: Conversation, kind: AttentionKind, at: number, quiet = false): void => {
    const byReview = kind === 'review' || quiet;
    const looked = seen(c.id, byReview);
    if (!looked) alerts.set(c.id, { kind, at, byReview });
    if (!quiet && (mode === 'always' || (mode === 'unseen' && !looked))) opts.notify({ conversation: c.id, kind, ...noticeText(c, kind, reviews.get(c.id)) });
  };

  const publish = (): void => {
    const marks: Marks = {};
    const needs: AttentionItem[] = [];
    const working: AttentionList['working'] = [];
    let alerted = 0;
    let running = 0;
    for (const c of convs.values()) {
      if (!relevant(c)) continue;
      const state = stateMark(c);
      const told = alerts.get(c.id);
      const alert = told !== undefined;
      const kind = kindOf(c);
      const review = kind === 'review' ? reviews.get(c.id) : undefined;
      const where = { conversation: c.id, ...(c.context ? { context: c.context } : {}) };
      if (alert) alerted += 1;
      if (state === 'working') running += 1;
      if (kind) needs.push({ ...where, kind, ...noticeText(c, kind, review), at: review?.at ?? told?.at ?? c.updatedAt });
      else if (state) working.push(where);
      if (told?.byReview) for (const leaf of doc ? reviewLeaves(doc, c.id) : []) marks[leaf] = { alert: true };
      if (!state && !alert) continue;
      for (const leaf of doc ? leavesShowing(doc, c.id) : []) marks[leaf] = { ...(state ? { state } : {}), ...(alert ? { alert } : {}) };
    }
    // 同じ印を何度も配らない。木やフォーカスは印と関係なく頻繁に変わる。
    const view: AttentionView = { marks, list: { needs, working } };
    const summary: AttentionSummary = { working: running, waiting: needs.filter((n) => n.kind === 'waiting').length, alert: alerted, needs: needs.length };
    const key = JSON.stringify(view);
    if (key === last) return;
    last = key;
    opts.publish(view, summary);
  };

  /** 見ている会話の、見ていない印を外す。 */
  const clearSeen = (): void => {
    for (const [id, a] of [...alerts]) if (seen(id, a.byReview)) alerts.delete(id);
  };

  return {
    /** 会話の一覧の全量。差分を当てた後の一覧を渡す。 */
    update: (list: Conversation[]): void => {
      const next = new Map(list.map((c) => [c.id, c]));
      replaced = handedOver(list);
      for (const c of list) {
        const kind = noticeOf(convs.get(c.id), c);
        // 次のターンが始まったら、前のターンの知らせは用済み。レビューの頼みは、ターンの途中で届く。
        if (stateMark(c) === 'working' && !['review', 'undelivered'].includes(alerts.get(c.id)?.kind ?? '')) alerts.delete(c.id);
        // 片付けた送信の知らせは用済み。
        if (alerts.get(c.id)?.kind === 'undelivered' && !c.undelivered?.length) alerts.delete(c.id);
        // 答える前に止めた会話は、待っていたものがもう無い。
        if (alerts.get(c.id)?.kind === 'waiting' && stateMark(c) !== 'waiting') alerts.delete(c.id);
        if (!kind || !relevant(c)) continue;
        // 確認待ちと届かなかった送信はターンの終わりではないので、覚えを残す。
        const asked = (kind === 'done' || kind === 'failed') && askedInTurn.delete(c.id);
        tell(c, kind, c.updatedAt, asked && kind === 'done');
      }
      for (const id of [...alerts.keys()]) if (!next.has(id)) alerts.delete(id);
      convs = next;
      publish();
    },
    /** 頼まれたレビューの全量。初めに受けた頼みは、覚えるだけにする。 */
    reviews: (list: ReviewRequest[]): void => {
      const known = new Set([...reviews.values()].map((r) => r.id));
      reviews = new Map(list.map((r) => [r.conversation, r]));
      for (const r of list) {
        const c = convs.get(r.conversation);
        if (!reviewsLoaded || known.has(r.id) || !c || !relevant(c)) continue;
        if (stateMark(c) === 'working') askedInTurn.add(c.id);
        tell(c, 'review', r.at);
      }
      for (const [id, a] of [...alerts]) if (a.kind === 'review' && !reviews.has(id)) alerts.delete(id);
      reviewsLoaded = true;
      publish();
    },
    /** 要対応に出している種類。要対応に無ければ undefined。 */
    kindOf: (id: ConversationId): AttentionKind | undefined => {
      const c = convs.get(id);
      return c && relevant(c) ? kindOf(c) : undefined;
    },
    /** 木か、OS の窓のフォーカスが変わったとき。 */
    view: (d: LayoutDoc, isLooking: (leaf: string) => boolean): void => {
      doc = d;
      looking = isLooking;
      clearSeen();
      publish();
    },
    setMode: (m: NotifyMode): void => {
      mode = m;
    },
    conversation: (id: ConversationId): Conversation | undefined => convs.get(id),
  };
};

export type Attention = ReturnType<typeof createAttention>;

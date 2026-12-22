// 会話の状態から、葉の印と OS へ出す知らせを決める。素の TS で書き、メインが会話の一覧と木と OS の窓のフォーカスを渡す。
// 知らせの出どころは会話の持ち主（サーバー）で、葉は休んでいても開いていなくてもよい（端末のベルと Slack の通知と同じ向き）。
import type { Conversation, ConversationId, Intent } from '@durun-os/sdk';
import { activeWorkspace, frontLeaves } from './layout.ts';
import { outerOf, parentOf, subtreeIds, workspaceOf } from './tree.ts';
import type { FreeProps, LayoutAction, LayoutDoc } from './types.ts';

/** 葉の印。state は今の様子、alert は知らせたのにまだ見ていないこと（Windows の FlashWindowEx の FLASHW_TIMERNOFG と同じく、見るまで残す）。 */
export type LeafMark = { state?: 'working' | 'waiting'; alert?: boolean };
export type Marks = Record<string, LeafMark>;
export type NoticeKind = 'done' | 'waiting' | 'failed';
export type Notice = { conversation: ConversationId; kind: NoticeKind; title: string; body: string };
/** OS の通知を出す条件。unseen は見ていない会話だけ、always はいつも、off は出さない。 */
export type NotifyMode = 'unseen' | 'always' | 'off';
/** ホストがタスクバーの重ねるアイコン・進捗・点滅に使う数。needs は答え待ちか見ていない知らせのある会話の数（Dock のバッジの数）。 */
export type AttentionSummary = { working: number; waiting: number; alert: number; needs: number };

/** 会話を開くアプリ。会話の葉が 1 つも無いときに、通知から開く先。 */
export const CONVERSATION_APP = 'session-chat';

export const conversationIntent = (c: Pick<Conversation, 'id' | 'context'>): Intent => ({ action: 'view', type: CONVERSATION_APP, target: c.id, ...(c.context ? { context: c.context } : {}) });

/** その会話を出している葉。会話の id は durun-os が振る一意の値なので、Intent の target と照らせば足りる。 */
export const leavesShowing = (doc: LayoutDoc, id: ConversationId): string[] =>
  Object.values(doc.nodes).flatMap((n) => (n.kind === 'leaf' && n.intent.target === id ? [n.id] : []));

/** 待っているものの鍵。見るだけの会話は pending を持たないので、状態の waiting を 1 つの鍵にする。 */
const waitingKeys = (c: Conversation): string[] => (c.pending.length ? c.pending.map((p) => p.id) : c.state === 'waiting' ? ['waiting'] : []);

const isBusy = (c: Conversation): boolean => c.state === 'working' || c.state === 'waiting';

export const stateMark = (c: Conversation): LeafMark['state'] => (waitingKeys(c).length ? 'waiting' : c.state === 'working' || c.state === 'starting' ? 'working' : undefined);

/** 前の様子から次の様子へ移ったときに出す知らせ。初めて見た会話は、今の様子を覚えるだけにする。 */
export const noticeOf = (prev: Conversation | undefined, next: Conversation): NoticeKind | undefined => {
  if (!prev) return undefined;
  const before = new Set(waitingKeys(prev));
  if (waitingKeys(next).some((k) => !before.has(k))) return 'waiting';
  if (isBusy(prev) && next.state === 'idle') return 'done';
  if (isBusy(prev) && next.state === 'failed') return 'failed';
  return undefined;
};

const BODY_LIMIT = 80;
const short = (s: string): string => (s.length > BODY_LIMIT ? `${s.slice(0, BODY_LIMIT - 1)}…` : s);

export const noticeText = (c: Conversation, kind: NoticeKind): { title: string; body: string } => {
  const title = c.title || c.cwd.split(/[\\/]/).filter(Boolean).at(-1) || '会話';
  if (kind === 'done') return { title, body: '返答が終わりました' };
  if (kind === 'failed') return { title, body: 'エラーで止まりました' };
  const p = c.pending.at(-1);
  if (p?.kind === 'permission') return { title, body: short(`${p.tool} の許可を待っています`) };
  if (p?.kind === 'question') return { title, body: short(p.questions[0]?.question ?? '質問の答えを待っています') };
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

/** 知らせから飛ぶ先の葉。見えている葉を先に、無ければどれか 1 つ。 */
export const targetLeaf = (doc: LayoutDoc, id: ConversationId): string | undefined => {
  const all = leavesShowing(doc, id);
  const front = frontLeaves(doc);
  return all.find((l) => front.includes(l)) ?? all[0];
};

type Options = {
  notify: (n: Notice) => void;
  publish: (marks: Marks, summary: AttentionSummary) => void;
};

/**
 * 会話の一覧と木と「人間が見ている葉」から、印と知らせを決める。
 * 持つセッションは葉が無くても知らせる。見るだけのセッションは葉を開いているときだけ知らせる（端末が自分でベルを鳴らすため）。
 */
export const createAttention = (opts: Options) => {
  let convs = new Map<ConversationId, Conversation>();
  const alerts = new Set<ConversationId>();
  let doc: LayoutDoc | undefined;
  let looking: (leaf: string) => boolean = () => false;
  let mode: NotifyMode = 'unseen';
  let last = '';

  const relevant = (c: Conversation): boolean => c.ownership === 'owned' || (!!doc && leavesShowing(doc, c.id).length > 0);
  const seen = (id: ConversationId): boolean => !!doc && leavesShowing(doc, id).some(looking);

  const publish = (): void => {
    const marks: Marks = {};
    const summary: AttentionSummary = { working: 0, waiting: 0, alert: 0, needs: 0 };
    for (const c of convs.values()) {
      if (!relevant(c)) continue;
      const state = stateMark(c);
      const alert = alerts.has(c.id);
      if (state) summary[state] += 1;
      if (alert) summary.alert += 1;
      if (alert || state === 'waiting') summary.needs += 1;
      if (!state && !alert) continue;
      for (const leaf of doc ? leavesShowing(doc, c.id) : []) marks[leaf] = { ...(state ? { state } : {}), ...(alert ? { alert } : {}) };
    }
    // 同じ印を何度も配らない。木やフォーカスは印と関係なく頻繁に変わる。
    const key = JSON.stringify([marks, summary]);
    if (key === last) return;
    last = key;
    opts.publish(marks, summary);
  };

  /** 見ている会話の、見ていない印を外す。 */
  const clearSeen = (): void => {
    for (const id of [...alerts]) if (seen(id)) alerts.delete(id);
  };

  return {
    /** 会話の一覧の全量。差分を当てた後の一覧を渡す。 */
    update: (list: Conversation[]): void => {
      const next = new Map(list.map((c) => [c.id, c]));
      for (const c of list) {
        const kind = noticeOf(convs.get(c.id), c);
        // 次のターンが始まったら、前のターンの知らせは用済み。
        if (stateMark(c) === 'working') alerts.delete(c.id);
        if (!kind || !relevant(c)) continue;
        const looked = seen(c.id);
        if (!looked) alerts.add(c.id);
        if (mode === 'always' || (mode === 'unseen' && !looked)) opts.notify({ conversation: c.id, kind, ...noticeText(c, kind) });
      }
      for (const id of alerts) if (!next.has(id)) alerts.delete(id);
      convs = next;
      publish();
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

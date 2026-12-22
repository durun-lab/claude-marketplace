// 一覧と履歴の差分の当て方と、画面に出す短い言葉。描画から分けて、素の TS で持つ。
import type { Account, AccountLimit, AccountsPatch, Conversation, ConversationsPatch, Delivery, HistoryPatch, HookHealth, Item, Op, Question, Sender, StartOptions, UnsentDelivery, FailedDelivery } from '@durun-os/sdk';
import { visibleText } from '@durun-os/sdk/text';

const bySeq = (a: Item, b: Item): number => a.seq - b.seq;

/** 書き途中から確定への置き換えは同じ id の update で届く。無い id の update は末尾に足す。 */
export const applyHistory = (items: Item[], p: HistoryPatch): Item[] => {
  const removed = new Set(p.remove ?? []);
  const updates = new Map((p.update ?? []).map((i) => [i.id, i]));
  const next = items.filter((i) => !removed.has(i.id)).map((i) => updates.get(i.id) ?? i);
  const known = new Set(next.map((i) => i.id));
  const added = [...(p.update ?? []), ...(p.append ?? [])].filter((i) => !known.has(i.id));
  return [...next, ...new Map(added.map((i) => [i.id, i])).values()].sort(bySeq);
};

/** 古い分のページを前に足す。すでにある id は今の中身を残す。 */
export const prependOlder = (items: Item[], older: Item[]): Item[] => {
  const known = new Set(items.map((i) => i.id));
  return [...older.filter((i) => !known.has(i.id)), ...items].sort(bySeq);
};

export const applyList = (list: Conversation[], p: ConversationsPatch): Conversation[] => {
  const gone = new Set([...p.remove, ...p.upsert.map((c) => c.id)]);
  return [...p.upsert, ...list.filter((c) => !gone.has(c.id))].sort((a, b) => b.updatedAt - a.updatedAt);
};

export const applyAccounts = (list: Account[], p: AccountsPatch): Account[] => {
  // 選択肢の並びが動かないよう、変わったアカウントは元の位置で置き換える。
  const next = new Map(list.map((a) => [a.id, a]));
  for (const a of p.upsert) next.set(a.id, a);
  for (const id of p.remove) next.delete(id);
  return [...next.values()];
};

const LIMIT_LABEL: Record<AccountLimit['state'], string> = { ok: '', warning: '上限が近い', reached: '上限' };

/** 会話の見出しに出すアカウント。身元が聞けていなければ「分からない」。 */
export const accountLabel = (c: Conversation, accounts: Account[]): { text: string; detail: string } => {
  const a = accounts.find((x) => x.id === c.account);
  if (!a) return { text: c.account === 'default' ? '既定' : '不明', detail: '身元 分からない' };
  const limit = a.limit && LIMIT_LABEL[a.limit.state];
  const pct = a.limit?.utilization === undefined ? '' : ` ${Math.round(a.limit.utilization * 100)}%`;
  const text = [a.label, a.group ? `（${a.group}）` : '', limit ? ` ${limit}${pct}` : ''].join('');
  const who = a.identity ? [a.identity.email, a.identity.plan].filter(Boolean).join(' ') || '分からない' : '分からない';
  return { text, detail: `身元 ${who}` };
};

const STATE_LABEL: Record<Conversation['state'], string> = {
  starting: '起動中',
  idle: '待機',
  working: '作業中',
  waiting: '答え待ち',
  stopped: '停止',
  failed: '失敗',
  unknown: '不明',
};
export const stateLabel = (c: Conversation): string => STATE_LABEL[c.state];

export const ownerLabel = (c: Conversation): string => (c.ownership === 'owned' ? '持つ' : '見るだけ');

const HOOK_LABEL: Record<HookHealth['state'], string> = { ok: '正常', degraded: '一部欠け', silent: '無音', off: '未接続' };
export const hookLabel = (h: HookHealth): string => HOOK_LABEL[h.state];

/** フックの種類ごとの、来た数 / 来るはずだった数。 */
export const hookDetail = (h: HookHealth): string =>
  Object.entries(h.byEvent)
    .map(([name, c]) => `${name} ${c.received}/${c.expected}${c.failed ? `（失敗 ${c.failed}）` : ''}`)
    .join('\n');

/** Claude Code の --model が受ける別名。ここに無い名前（フルのモデル名など）は「その他」で入れる。 */
export const MODEL_ALIASES = ['opus', 'sonnet', 'fable', 'haiku'] as const;

/** 選び欄の「その他」を表す値。モデル名としては使われない。 */
export const MODEL_OTHER = '*other';

/** 選び欄の値。空は既定、別名はそのまま、ほかは「その他」。 */
export const modelChoice = (model: string): string => (model === '' || (MODEL_ALIASES as readonly string[]).includes(model) ? model : MODEL_OTHER);

/** モデルの選び欄の項目。extra は、別名に無い今のモデル名。 */
export const modelOptions = (defaultLabel = '既定', extra?: string): { value: string; label: string }[] => [
  { value: '', label: defaultLabel },
  ...MODEL_ALIASES.map((m) => ({ value: m, label: m })),
  ...(extra ? [{ value: extra, label: extra }] : []),
  { value: MODEL_OTHER, label: 'その他' },
];

/** 送信欄のモデルの選び欄。既定で動いている会話は、実際に使ったモデル名を添える。欄が狭いので、どれにも付く claude- は省く。 */
export const conversationModel = (c: Conversation): { value: string; options: { value: string; label: string }[]; detail: string } => {
  const value = c.model?.picked ?? '';
  const used = c.model?.used;
  const custom = modelChoice(value) === MODEL_OTHER ? value : undefined;
  return { value, options: modelOptions(used && !value ? `既定（${used.replace(/^claude-/, '')}）` : '既定', custom), detail: `最後のターンのモデル: ${used ?? '分からない'}` };
};

/** Agent SDK の PermissionMode が受ける値。名前は Claude Code の --permission-mode と同じ。 */
export const PERMISSION_MODES: readonly { value: string; label: string; description: string }[] = [
  { value: 'default', label: '標準', description: '許可の無いツールは、そのつど確かめる。' },
  { value: 'acceptEdits', label: '編集を許す', description: 'ファイルの編集は確かめず、ほかは確かめる。' },
  { value: 'plan', label: '計画', description: '読むだけで、計画を立てて止まる。' },
  { value: 'auto', label: '自動', description: '分類器が安全と見たツールは確かめず通す。' },
  { value: 'dontAsk', label: '確認しない', description: '許可の無いツールは、確かめずに断る。' },
  { value: 'bypassPermissions', label: 'すべて許す', description: '確かめずにすべて通す。' },
];

export type StartForm = { cwd: string; model: string; permissionMode: string; account: string };

/** 空の項目は渡さず、起動側の既定に任せる。permissionMode の default とアカウントの default も既定なので渡さない。 */
export const startOptions = (f: StartForm): StartOptions => ({
  cwd: f.cwd.trim(),
  ...(f.model.trim() ? { model: f.model.trim() } : {}),
  ...(f.permissionMode && f.permissionMode !== 'default' ? { permissionMode: f.permissionMode } : {}),
  ...(f.account && f.account !== 'default' ? { account: f.account } : {}),
});

/** 引き継いだ先の、今の会話。次の会話の origin が前の会話を指すのをたどる。引き継いでいなければ undefined。 */
export const latestOf = (list: Conversation[], id: string): Conversation | undefined => {
  const next = list.find((c) => c.origin?.kind === 'handover' && c.origin.conversation === id);
  return next && (latestOf(list, next.id) ?? next);
};

/**
 * 葉に出している会話が引き継がれたときの替わり先。live は、引き継ぐ前からこの葉が出していた会話。
 * 引き継いだ後に人間が開いた会話は live にならないので、替えずに履歴を読ませる。
 */
export const followHandover = (list: Conversation[], shown: string, live: string | undefined): { live: string | undefined; show?: Conversation } => {
  if (!list.some((c) => c.id === shown)) return { live };
  const last = latestOf(list, shown);
  if (!last) return { live: shown };
  return live === shown ? { live: last.id, show: last } : { live };
};

/** できない操作の理由。できるなら undefined。 */
export const whyNot = (c: Conversation, op: Op): string | undefined => {
  const v = c.can[op];
  return v === true ? undefined : v.no;
};

const SUMMARY_MAX = 80;

/** ツールの入力を 1 行にする。長ければ切る。 */
export const inputSummary = (input: unknown): string => {
  const s = typeof input === 'string' ? input : (JSON.stringify(input) ?? '');
  const one = visibleText(s).replace(/\s+/g, ' ');
  return one.length > SUMMARY_MAX ? `${one.slice(0, SUMMARY_MAX)}…` : one;
};

/** 1 つの質問への入力。選んだ選択肢のラベルと、「その他」の自由記述。 */
export type Choice = { picked: string[]; other: string };

export const emptyChoice: Choice = { picked: [], other: '' };

/** 単一選択は選び直しで置き換え（「その他」は消す）、複数選択は入れ替える。 */
export const togglePick = (c: Choice, label: string, multi: boolean): Choice => {
  if (!multi) return { picked: [label], other: '' };
  return { ...c, picked: c.picked.includes(label) ? c.picked.filter((l) => l !== label) : [...c.picked, label] };
};

/** 答えの文字列。選んだラベルと「その他」の記述を ", " でつなぐ（Claude Code の端末と同じ形）。 */
export const answerOf = (c: Choice): string => [...c.picked, c.other.trim()].filter(Boolean).join(', ');

/** 質問の文をキーにした答えの表。1 問でも空なら undefined。 */
export const collectAnswers = (questions: Question[], choices: Choice[]): Record<string, string> | undefined => {
  const entries = questions.map((q, i) => [q.question, answerOf(choices[i] ?? emptyChoice)] as const);
  return entries.length > 0 && entries.every(([, a]) => a !== '') ? Object.fromEntries(entries) : undefined;
};

export type RewindAs = 'inPlace' | 'fork';

/** 発言の本文。文でない中身（画像など）は除く。 */
export const textOfItem = (item: Item): string => item.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');

/**
 * 発言の直前まで戻せない理由。会話の可否を先に見て、point を渡すと行き先としての可否も見る。
 * 「最初の発言」は、前の項目がまだ読まれていないだけなら言い切れないので、サーバーに任せる。
 */
export const whyNotRewind = (c: Conversation, point?: { items: Item[]; hasMore: boolean; item: Item }): string | undefined => {
  const no = whyNot(c, 'rewind');
  if (no !== undefined || !point) return no;
  const at = point.items.findIndex((i) => i.id === point.item.id);
  if (point.items.slice(at + 1).some((i) => i.kind === 'clear')) return 'クリアより前の発言には戻せません';
  const first = at === 0 ? !point.hasMore : point.items[at - 1]?.kind === 'clear';
  return first ? '最初の発言より前には戻せません' : undefined;
};

/** 1 つの送信の新しい状態を当てる。並びは最初に届いた順のまま。 */
export const applyDelivery = (all: Delivery[], d: Delivery): Delivery[] => (all.some((x) => x.clientId === d.clientId) ? all.map((x) => (x.clientId === d.clientId ? d : x)) : [...all, d]);

export type HeldDelivery = Delivery & { unsent: UnsentDelivery };

/** 取り消せないのは引き継ぎの最初の発言だけで、これは人間の発言より先に届く。 */
const heldRank = (d: HeldDelivery): number => (d.unsent.can.cancel !== true ? 0 : d.unsent.sender.kind === 'human' ? 1 : 2);

/** 待たせている送信を、届く順に並べる。queued はすぐ流れるので出さない。 */
export const heldOf = (all: Delivery[]): HeldDelivery[] => all.filter((d): d is HeldDelivery => d.state === 'held' && d.unsent !== undefined).sort((a, b) => heldRank(a) - heldRank(b));

export const holdReasons = (held: HeldDelivery[]): string => [...new Set(held.flatMap((d) => d.reason ?? []))].join(' / ');

export type FailedSend = Delivery & { failed: FailedDelivery };

export const failedOf = (all: Delivery[]): FailedSend[] => all.filter((d): d is FailedSend => d.failed !== undefined);

/** 届かなかった送信のやり直し方。人間の本文だけをやり直せる。添付は残らないので、あったものは送信欄で付け直す。 */
export const retryOf = ({ sender, text, files }: FailedDelivery): 'send' | 'draft' | 'none' => {
  if (sender.kind !== 'human' || !text.trim()) return 'none';
  return files?.length ? 'draft' : 'send';
};

/** 履歴に出さない項目。待たせている送信は送信欄の上に、届かなかった送信は専用の欄に出す。 */
export const unseenItems = (all: Delivery[]): Set<string | undefined> => new Set([...heldOf(all), ...all.filter((d) => d.state === 'failed')].map((d) => d.item));

/** 履歴の下の欄に並ぶものの鍵。届いた、消えた、並びが変わったのどれでも変わる。 */
export const waitingKey = (c: Conversation, all: Delivery[]): string =>
  JSON.stringify([c.pending.map((p) => p.id), c.unverifiedIdentity !== undefined, failedOf(all).map((d) => d.clientId), heldOf(all).map((d) => d.clientId)]);

/** 直している送信が待ちから外れていれば、その訳。まだ待っていれば undefined。 */
export const lostEdit = (all: Delivery[], clientId: string): string | undefined => {
  const d = all.find((x) => x.clientId === clientId);
  if (d?.state === 'held' || d?.state === 'queued') return undefined;
  return d?.state === 'cancelled' ? 'この送信は取り消されました' : '待ちが済み、直す前の本文を送りました';
};

const SENDER_LABEL: Record<Sender['kind'], string> = { human: 'あなた', app: 'アプリ', agent: 'エージェント', workflow: 'ワークフロー' };

/** 送り手の名前。エージェントは id が送り手の会話なので、一覧にあれば題名を添える。 */
export const senderLabel = (s: Sender, list: Conversation[]): string => {
  const from = s.kind === 'agent' ? list.find((c) => c.id === s.id)?.title : undefined;
  return from ? `${SENDER_LABEL[s.kind]}（${from}）` : SENDER_LABEL[s.kind];
};

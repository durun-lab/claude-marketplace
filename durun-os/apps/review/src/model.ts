// 指摘の形と、会話へ送る 1 通の文面。画面から切り離してテストする。
import type { Conversation, DiffBase, DiffLine, DiffTarget, FileStatus, ReviewRequest, ReviewsPatch } from '@durun-os/sdk';

/** 差分の 1 行への指摘。side は行番号がどちらの側のものか（消した行は比べた相手の行番号）。text は書いたときの行の中身。 */
export type ReviewComment = { id: string; path: string; side: 'old' | 'new'; line: number; text: string; body: string };

/** 書いている途中の指摘。id があれば、付けた指摘を直している。 */
export type Writing = Omit<ReviewComment, 'id'> & { id?: string };
/** add は新しく付ける指摘、fix は付けた指摘の直し。それぞれ 1 つまで開ける。 */
export type Writings = { add?: Writing; fix?: Writing };

/** 行を押したとき。同じ行に書きかけがあれば、そのまま続ける。 */
export const startAdd = (w: Writings, at: Omit<Writing, 'id' | 'body'>): Writings =>
  w.add && anchorKey(w.add.path, w.add.side, w.add.line) === anchorKey(at.path, at.side, at.line) ? w : { ...w, add: { ...at, body: '' } };

/** 選び欄に並べる会話。片付けた会話（アーカイブとゴミ箱）と、次の会話へ引き継いだ会話は、もう仕事をしないので外す。 */
export const pickable = (list: Conversation[]): Conversation[] => {
  const handedOver = new Set(list.flatMap((c) => (c.origin?.kind === 'handover' ? [c.origin.conversation] : [])));
  return list.filter((c) => !c.place && !handedOver.has(c.id));
};

export const BASE_LABELS: Record<DiffBase, string> = { head: '作業ツリーと HEAD', branch: 'main との分岐点から' };
/** 会話が決めたコミットの範囲を選ぶ項目の名前。 */
export const RANGE_LABEL = '依頼の範囲';
export const isRange = (b: DiffTarget): boolean => b !== 'head' && b !== 'branch';

/** 人間が比較に選んだ 2 つ。 */
export type Compare = { from: string; to: string };
/** 参照の名前は .. を含めないので、この書き方はコミットの id の範囲（A..B）と混ざらない。 */
const COMPARE = /.\.\.\../;
export const isCompare = (b: DiffTarget): boolean => COMPARE.test(b);
export const compareTarget = ({ from, to }: Compare): DiffTarget => `${from}...${to}`;
/** git の参照の書き方になりえないものは、送る前に押せなくする。中身はサーバーが git に確かめさせる。 */
export const comparable = (v: string): boolean => v !== '' && !v.startsWith('-') && !v.includes('..') && !/\s/.test(v);

const DEFAULT_FROM = ['origin/main', 'origin/master', 'main', 'master'];
/** 比較の欄の初めの値。既定のブランチと今の HEAD。 */
export const defaultCompare = (b: { local: string[]; remote: string[] } | undefined): Compare => ({ from: DEFAULT_FROM.find((n) => b?.local.includes(n) || b?.remote.includes(n)) ?? '', to: 'HEAD' });

export const applyRequests = (list: ReviewRequest[], p: ReviewsPatch): ReviewRequest[] => {
  const gone = new Set([...p.remove, ...p.upsert.map((r) => r.id)]);
  return [...list.filter((r) => !gone.has(r.id)), ...p.upsert];
};

/** 送る前の指摘と見ている範囲。葉を休ませても失わないように覚え、target が替われば捨てる。request は、範囲を合わせ終えた頼み。 */
export type ReviewState = { target: string; base: DiffTarget; compare?: Compare; path?: string; comments: ReviewComment[]; summary: string; request?: string; writings?: Writings };

/** 版を上げると、前の版で書いた値がすべて migrate の確かめを通る。 */
export const STATE_VERSION = 4;

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isOptionalString = (v: unknown): boolean => v === undefined || typeof v === 'string';
const isTarget = (v: unknown): boolean => typeof v === 'string' && (v === 'head' || v === 'branch' || v.includes('..'));
const isCompareValue = (v: unknown): boolean => v === undefined || (isRecord(v) && typeof v.from === 'string' && typeof v.to === 'string');
/** 付けた指摘も書きかけも同じ形で、書きかけだけ id が無いことがある。 */
const isWriting = (v: unknown): boolean =>
  isRecord(v) && isOptionalString(v.id) && typeof v.path === 'string' && (v.side === 'old' || v.side === 'new') && typeof v.line === 'number' && typeof v.text === 'string' && typeof v.body === 'string';
const isComment = (v: unknown): boolean => isWriting(v) && typeof (v as Raw).id === 'string';
const isWritings = (v: unknown): boolean => v === undefined || (isRecord(v) && [v.add, v.fix].every((w) => w === undefined || isWriting(w)));

/** 前の版は、後の版が足した項目が無いだけで同じ形。形が違えば捨てて、初期状態で開く。 */
export const migrateState = (old: unknown, from: number): ReviewState | undefined => {
  if (![1, 2, 3].includes(from) || !isRecord(old)) return undefined;
  const ok =
    typeof old.target === 'string' && isTarget(old.base) && isOptionalString(old.path) && Array.isArray(old.comments) && old.comments.every(isComment) && typeof old.summary === 'string' && isOptionalString(old.request) && isWritings(old.writings) && isCompareValue(old.compare);
  return ok ? (old as ReviewState) : undefined;
};

/** まだ合わせていない頼みの範囲に切り替える。書きかけの指摘があれば、行が動かないよう今の範囲のままにする。 */
export const followRequest = (s: ReviewState, r: ReviewRequest | undefined): ReviewState => {
  if (!r || s.request === r.id) return s;
  return s.comments.length || s.writings?.add?.body.trim() ? { ...s, request: r.id } : { ...s, base: r.base, path: undefined, request: r.id };
};

/** 今「指摘なし」を押せない理由。seen は頼まれた範囲の差分を一度出したこと、shown は今選んでいる範囲の差分が出ていること。 */
export const approveBlock = (o: { comments: number; writings?: Writings; seen: boolean; shown: boolean }): string | undefined => {
  if (o.comments) return '書いた指摘があります';
  if ([o.writings?.add, o.writings?.fix].some((w) => w?.body.trim())) return '書きかけの指摘があります';
  return o.seen && o.shown ? undefined : '頼まれた範囲の差分が、まだ出ていません';
};

type Sent = { comments: readonly ReviewComment[]; summary: string };

/** 送り終えた分だけを外す。送る間に足した指摘、直した指摘、書き替えたひとことは残す。 */
export const afterSent = (s: ReviewState, sent: Sent): Pick<ReviewState, 'comments' | 'summary'> => {
  const fix = s.writings?.fix;
  const done = (c: ReviewComment): boolean => sent.comments.some((x) => x.id === c.id && x.body === c.body) && !(fix?.id === c.id && fix.body !== c.body);
  return { comments: s.comments.filter((c) => !done(c)), summary: s.summary === sent.summary ? '' : s.summary };
};

const STATUS_MARKS: Record<FileStatus, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: 'U' };
export const statusMark = (s: FileStatus): string => STATUS_MARKS[s];

/** 指摘を付ける行の側と行番号。消した行は比べた相手の行番号、ほかは作業ツリーの行番号を使う。 */
export const anchorOf = (l: DiffLine): { side: 'old' | 'new'; line: number } | undefined => {
  if (l.kind === 'del') return l.old === undefined ? undefined : { side: 'old', line: l.old };
  return l.new === undefined ? undefined : { side: 'new', line: l.new };
};

export const anchorKey = (path: string, side: 'old' | 'new', line: number): string => `${path}\0${side}\0${line}`;

const byPlace = (a: ReviewComment, b: ReviewComment): number => a.path.localeCompare(b.path) || a.line - b.line || (a.side === b.side ? 0 : a.side === 'old' ? -1 : 1);

/** 1 通の書き出し。何と何を比べた差分かと、行番号がどの版のものかを会話に伝える。 */
type Where = { base: DiffTarget; baseLabel: string; requested?: boolean; summary?: string };
const headOf = (o: Where, rest: string): string[] => {
  const where = isRange(o.base) ? `範囲: ${o.baseLabel}。行番号は範囲の終わりのコミットのもの` : `比べた相手: ${o.baseLabel}`;
  return [`${o.requested ? '頼まれた差分のレビューです' : '差分のレビューです'}（${where}）。${rest}`, ...(o.summary?.trim() ? [`全体: ${o.summary.trim()}`] : [])];
};

/** 指摘なしで返す 1 通。 */
export const approveMessage = (o: Where): string => headOf(o, '指摘はありません。').join('\n\n');

/**
 * 会話へ送る 1 通。GitHub のレビューのように、ファイル名と行番号を見出しにして、書いたときの行を引用で添える。
 * 行番号は会話が直すとずれるので、引用の行で場所を探せるようにする。
 */
export const reviewMessage = (comments: readonly ReviewComment[], o: Where): string => {
  const items = [...comments].sort(byPlace).map((c, i) => {
    const where = `${c.path}:${c.line}${c.side === 'old' ? '（消した行。比べた相手の行番号）' : ''}`;
    const quoted = c.text.trim() ? `   > ${c.text.trim()}` : '   >（空の行）';
    const body = c.body.trim().split('\n').map((l) => `   ${l}`);
    return [`${i + 1}. ${where}`, quoted, ...body].join('\n');
  });
  return [...headOf(o, `指摘 ${comments.length} 件に対応してください。`), ...items].join('\n\n');
};

/** 送る前に空の指摘を捨てる。 */
export const sendable = (comments: readonly ReviewComment[]): ReviewComment[] => comments.filter((c) => c.body.trim() !== '');

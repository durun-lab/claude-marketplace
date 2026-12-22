// 指摘の形と、会話へ送る 1 通の文面。画面から切り離してテストする。
import type { Conversation, DiffBase, DiffLine, FileStatus } from '@durun-os/sdk';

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

const STATUS_MARKS: Record<FileStatus, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: 'U' };
export const statusMark = (s: FileStatus): string => STATUS_MARKS[s];

/** 指摘を付ける行の側と行番号。消した行は比べた相手の行番号、ほかは作業ツリーの行番号を使う。 */
export const anchorOf = (l: DiffLine): { side: 'old' | 'new'; line: number } | undefined => {
  if (l.kind === 'del') return l.old === undefined ? undefined : { side: 'old', line: l.old };
  return l.new === undefined ? undefined : { side: 'new', line: l.new };
};

export const anchorKey = (path: string, side: 'old' | 'new', line: number): string => `${path}\0${side}\0${line}`;

const byPlace = (a: ReviewComment, b: ReviewComment): number => a.path.localeCompare(b.path) || a.line - b.line || (a.side === b.side ? 0 : a.side === 'old' ? -1 : 1);

/**
 * 会話へ送る 1 通。GitHub のレビューのように、ファイル名と行番号を見出しにして、書いたときの行を引用で添える。
 * 行番号は会話が直すとずれるので、引用の行で場所を探せるようにする。
 */
export const reviewMessage = (comments: readonly ReviewComment[], o: { baseLabel: string; summary?: string }): string => {
  const head = `差分のレビューです（比べた相手: ${o.baseLabel}）。指摘 ${comments.length} 件に対応してください。`;
  const summary = o.summary?.trim() ? [`全体: ${o.summary.trim()}`] : [];
  const items = [...comments].sort(byPlace).map((c, i) => {
    const where = `${c.path}:${c.line}${c.side === 'old' ? '（消した行。比べた相手の行番号）' : ''}`;
    const quoted = c.text.trim() ? `   > ${c.text.trim()}` : '   >（空の行）';
    const body = c.body.trim().split('\n').map((l) => `   ${l}`);
    return [`${i + 1}. ${where}`, quoted, ...body].join('\n');
  });
  return [head, ...summary, ...items].join('\n\n');
};

/** 送る前に空の指摘を捨てる。 */
export const sendable = (comments: readonly ReviewComment[]): ReviewComment[] => comments.filter((c) => c.body.trim() !== '');

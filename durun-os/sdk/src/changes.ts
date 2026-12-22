// 会話の作業フォルダの変更（git の差分）の契約。サーバーもこの型を読む（型だけ）。
// 読むたびに git から作り直し、資源として配らない。画面は会話が止まったときと「再読み込み」で読み直す。
import type { ContextId } from './contexts.ts';
import type { Intent } from './index.ts';
import type { ConversationId } from './sessions.ts';

/** 比べる相手。head は作業ツリーと HEAD、branch は既定のブランチ（origin/HEAD、main など）との分岐点と作業ツリー。 */
export type DiffBase = 'head' | 'branch';
/** コミットどうしの範囲。git の A..B と同じく、A の次のコミットから B まで。A と B は省かないコミットの id。 */
export type DiffRange = `${string}..${string}`;
/** 人間が選んだ 2 つのブランチかコミット。GitHub の比較と同じく、2 つの分岐点から後ろ側までを比べる。読むたびに解き直す。 */
export type DiffCompare = `${string}...${string}`;
export type DiffTarget = DiffBase | DiffRange | DiffCompare;

/** 作業フォルダのリポジトリが持つブランチ。remote は取得済みのリモート追跡ブランチで、新しいコミットのあるものが先。 */
export type BranchList = { local: string[]; remote: string[]; error?: string };

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

/** 変更した 1 ファイル。path はリポジトリの根からの / 区切り。binary なら行数は 0。 */
export type ChangedFile = { path: string; oldPath?: string; status: FileStatus; additions: number; deletions: number; binary?: boolean };

/** 変更の一覧。git のリポジトリでなければ files は空で error に理由が入る。 */
export type ChangeSet = {
  conversation: ConversationId;
  /** リポジトリの根（worktree ならその根）。 */
  root: string;
  base: DiffTarget;
  /** 比べた相手の名前（'HEAD'、'origin/main との分岐点'）。範囲なら範囲の名前。 */
  baseLabel: string;
  /** 比べた相手のコミット。空のリポジトリでは無い。 */
  baseCommit?: string;
  files: ChangedFile[];
  error?: string;
};

/** 差分の 1 行。old は比べた相手の行番号、new は作業ツリーの行番号（範囲なら、範囲の終わりのコミットの行番号）。 */
export type DiffLine = { kind: 'context' | 'add' | 'del'; text: string; old?: number; new?: number };
export type DiffHunk = { header: string; lines: DiffLine[] };

/** 1 ファイルの差分。truncated は行数の上限で切ったとき。 */
export type FileDiff = { path: string; oldPath?: string; status: FileStatus; binary: boolean; hunks: DiffHunk[]; truncated?: boolean };

/** 差分のレビューの葉の Intent。target は会話の id。 */
export type ReviewIntent = Intent & { type: 'review'; target: ConversationId; context?: ContextId };

/** capability changes。読むだけ。失敗は reject で、理由を Error の message に入れる。 */
export type ChangesHost = {
  list: (conversation: ConversationId, base: DiffTarget) => Promise<ChangeSet>;
  /** path は list が返したもの。一覧に無いファイルは reject する。 */
  file: (conversation: ConversationId, base: DiffTarget, path: string) => Promise<FileDiff>;
  /** 比較に選べるブランチ。外へは取りに行かない。 */
  branches: (conversation: ConversationId) => Promise<BranchList>;
};

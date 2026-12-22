// コミットの範囲。会話や画面から届く文字列は git に確かめさせてコミットの id に替え、以後は id だけを git に渡す。
import type { DiffRange } from '@durun-os/sdk/changes';

/** 空の木。コミットの無いリポジトリの HEAD と、最初のコミットの親の代わりに比べる。 */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** 失敗を undefined で返す git。 */
type TryGit = (cwd: string, args: string[]) => Promise<string | undefined>;

const SHORT = 7;
const MAX_REF = 200;
const RANGE = /^([0-9a-f]{40}|[0-9a-f]{64})\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
/** git の参照の名前に使えない文字と、コミット 1 つにならない書き方（A..B、木の中のパス）。 */
const NOT_COMMIT = /[\s\x00-\x1f\x7f:?*[\\]|\.\./;

/** 省かないコミットの id 2 つの範囲だけを受ける。 */
export const parseRange = (v: string): { base: string; to: string } | undefined => {
  const m = RANGE.exec(v);
  return m?.[1] && m[2] ? { base: m[1], to: m[2] } : undefined;
};

const commitOf = async (git: TryGit, root: string, name: string, ref: string): Promise<string> => {
  // - で始まる値は git のオプションと読まれる。
  if (ref.startsWith('-') || ref.length > MAX_REF || NOT_COMMIT.test(ref)) throw new Error(`${name} には、コミットの id か HEAD~2 のような書き方を 1 つ渡してください: ${ref.slice(0, MAX_REF)}`);
  const id = await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (!id) throw new Error(`${name} のコミットが見つかりません: ${ref}`);
  return id;
};

/** from と to のどちらも含む範囲。後のコミットで HEAD が動いてもずれないよう、コミットの id で持つ。 */
export const resolveRange = async (git: TryGit, root: string, from: string, to: string): Promise<DiffRange> => {
  const [first, last] = [await commitOf(git, root, 'from', from), await commitOf(git, root, 'to', to)];
  if ((await git(root, ['merge-base', '--is-ancestor', first, last])) === undefined) throw new Error(`from（${from}）には、to（${to}）と同じか、それより古いコミットを渡してください。`);
  const parent = await git(root, ['rev-parse', '--verify', '--quiet', `${first}^1`]);
  return `${parent || EMPTY_TREE}..${last}`;
};

/** 「A...B」を 2 つの書き方に分ける。参照の名前は .. を含めないので、分け目は 1 つに決まる。中身は resolveCompare が確かめる。 */
export const parseCompare = (v: string): { from: string; to: string } | undefined => {
  const at = v.indexOf('...');
  const [from, to] = [v.slice(0, at), v.slice(at + 3)];
  return at > 0 && to ? { from, to } : undefined;
};

/** 2 つの分岐点から to までの範囲。ブランチが進んでも追えるよう、読むたびに解く。 */
export const resolveCompare = async (git: TryGit, root: string, from: string, to: string): Promise<{ base: string; to: string }> => {
  const [first, last] = [await commitOf(git, root, '比較元', from), await commitOf(git, root, '比較先', to)];
  const base = await git(root, ['merge-base', first, last]);
  if (!base) throw new Error(`${from} と ${to} には、共通のコミットがありません。`);
  return { base, to: last };
};

/** 画面と会話へ送る文に出す、比較の名前。 */
export const compareLabel = async (git: TryGit, root: string, names: { from: string; to: string }, range: { base: string; to: string }): Promise<string> => {
  const count = await git(root, ['rev-list', '--count', `${range.base}..${range.to}`]);
  return `${names.from}...${names.to}（${range.base.slice(0, SHORT)}..${range.to.slice(0, SHORT)}${count ? `、${count} コミット` : ''}）`;
};

/** 画面と会話へ送る文に出す範囲の名前。 */
export const rangeLabel = async (git: TryGit, root: string, { base, to }: { base: string; to: string }): Promise<string> => {
  const root0 = base === EMPTY_TREE;
  const count = await git(root, ['rev-list', '--count', root0 ? to : `${base}..${to}`]);
  return `${root0 ? '最初のコミット' : base.slice(0, SHORT)}..${to.slice(0, SHORT)}${count ? `（${count} コミット）` : ''}`;
};

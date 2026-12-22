// 会話の作業フォルダの変更を git から読む。読むたびに作り直し、表にも資源にも持たない。
// 比べる相手は作業ツリーと HEAD か、既定のブランチとの分岐点（GitHub の PR が見せる範囲に、まだコミットしていない分を足したもの）。会話が範囲を決めて頼んだレビューでは、コミットどうしを比べる。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runGit } from '@durun-os/claude-link/platform';
import type { BranchList, ChangedFile, ChangeSet, DiffHunk, DiffLine, DiffRange, DiffTarget, FileDiff, FileStatus } from '@durun-os/sdk/changes';
import { compareLabel, EMPTY_TREE, parseCompare, parseRange, rangeLabel, resolveCompare, resolveRange } from './changeRange.ts';

/** git を作業フォルダで実行して標準出力を返す。テストは差し替えずに本物の git を使う。 */
export type Git = (cwd: string, args: string[]) => Promise<string>;

/** 1 ファイルで画面に渡す行数の上限。超えた分は truncated で知らせる。 */
const MAX_LINES = 5000;
/** 追加したファイルの行を数えるのは、この大きさまで。 */
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;
/** 既定のブランチの候補。origin/HEAD が無いときに順に探す。worktree では手元の main が古いことが多いので origin を先に見る。 */
const DEFAULT_BRANCHES = ['origin/main', 'origin/master', 'main', 'master'];
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '-M'];
/** 選び欄に並べるブランチの数の上限。 */
const MAX_BRANCHES = 200;

export class UnknownFile extends Error {}

const split0 = (out: string): string[] => out.split('\0').filter((s, i, a) => s !== '' || i < a.length - 1);

const STATUS: Record<string, FileStatus> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'modified', C: 'added' };

/** --name-status -z の出力。R と C は古い名前と新しい名前の 2 つが続く。 */
export const parseNameStatus = (out: string): { path: string; oldPath?: string; status: FileStatus }[] => {
  const f = split0(out);
  const rows: { path: string; oldPath?: string; status: FileStatus }[] = [];
  for (let i = 0; i < f.length; ) {
    const code = f[i] ?? '';
    const status = STATUS[code[0] ?? ''] ?? 'modified';
    if (code[0] === 'R' || code[0] === 'C') {
      rows.push({ oldPath: f[i + 1] ?? '', path: f[i + 2] ?? '', status });
      i += 3;
    } else {
      rows.push({ path: f[i + 1] ?? '', status });
      i += 2;
    }
  }
  return rows.filter((r) => r.path);
};

/** --numstat -z の出力。名前を変えたファイルは数の後ろが空で、古い名前と新しい名前が続く。バイナリは - になる。 */
export const parseNumstat = (out: string): Map<string, { additions: number; deletions: number; binary: boolean }> => {
  const f = split0(out);
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (let i = 0; i < f.length; ) {
    const [a = '', d = '', path = ''] = (f[i] ?? '').split('\t');
    const binary = a === '-';
    const counts = { additions: binary ? 0 : Number(a), deletions: binary ? 0 : Number(d), binary };
    if (path) {
      map.set(path, counts);
      i += 1;
    } else {
      map.set(f[i + 2] ?? '', counts);
      i += 3;
    }
  }
  return map;
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** git diff の unified の出力を、行番号つきの塊に分ける（diff2html の読み方と同じ）。 */
export const parseUnified = (out: string, maxLines = MAX_LINES): { binary: boolean; hunks: DiffHunk[]; truncated: boolean } => {
  const hunks: DiffHunk[] = [];
  let cur: DiffHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  let count = 0;
  let binary = false;
  for (const raw of out.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const m = HUNK.exec(line);
    if (m) {
      if (count >= maxLines) return { binary, hunks, truncated: true };
      cur = { header: line, lines: [] };
      hunks.push(cur);
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      continue;
    }
    if (!cur) {
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true;
      continue;
    }
    const sign = line[0];
    let l: DiffLine | undefined;
    if (sign === ' ') l = { kind: 'context', text: line.slice(1), old: oldNo++, new: newNo++ };
    else if (sign === '+') l = { kind: 'add', text: line.slice(1), new: newNo++ };
    else if (sign === '-') l = { kind: 'del', text: line.slice(1), old: oldNo++ };
    if (!l) continue;
    if (count >= maxLines) return { binary, hunks, truncated: true };
    cur.lines.push(l);
    count += 1;
  }
  return { binary, hunks, truncated: false };
};

/** 先頭に NUL を含めばバイナリとみなす（git と同じ判定）。 */
const looksBinary = (buf: Buffer): boolean => buf.subarray(0, 8000).includes(0);

const linesOf = (text: string): string[] => {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

const errorText = (e: unknown): string => ((e as { stderr?: string }).stderr || (e as Error).message || String(e)).trim();

export const createChanges = (deps: { cwdOf: (conversation: string) => string | undefined; git?: Git }) => {
  const git: Git = deps.git ?? runGit;

  const tryGit = async (cwd: string, args: string[]): Promise<string | undefined> => {
    try {
      return (await git(cwd, args)).trim();
    } catch {
      return undefined;
    }
  };

  /** 既定のブランチ。origin/HEAD が指す先を先に見る。 */
  const defaultBranch = async (root: string): Promise<string | undefined> => {
    const head = await tryGit(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD']);
    const candidates = [...(head && head !== 'origin/HEAD' ? [head] : []), ...DEFAULT_BRANCHES];
    for (const ref of candidates) if (await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) return ref;
    return undefined;
  };

  type Base = { commit: string; label: string; real: boolean; to?: string };

  const compared = async (root: string, names: { from: string; to: string }): Promise<Base | { error: string }> => {
    try {
      const range = await resolveCompare(tryGit, root, names.from, names.to);
      return { commit: range.base, to: range.to, label: await compareLabel(tryGit, root, names, range), real: true };
    } catch (e) {
      return { error: (e as Error).message };
    }
  };

  /** 比べる相手のコミットと名前。to は範囲の終わりのコミットで、無ければ作業ツリーと比べる。決められなければ理由を返す。 */
  const resolveBase = async (root: string, base: DiffTarget): Promise<Base | { error: string }> => {
    if (base !== 'head' && base !== 'branch') {
      const names = parseCompare(base);
      if (names) return compared(root, names);
      const range = parseRange(base);
      return range ? { commit: range.base, to: range.to, label: await rangeLabel(tryGit, root, range), real: range.base !== EMPTY_TREE } : { error: '範囲の書き方が違います' };
    }
    const head = await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    if (base === 'head') return head ? { commit: head, label: 'HEAD', real: true } : { commit: EMPTY_TREE, label: 'HEAD（コミットなし）', real: false };
    if (!head) return { error: 'まだコミットがありません' };
    const branch = await defaultBranch(root);
    if (!branch) return { error: '既定のブランチ（main など）が見つかりません' };
    const mergeBase = await tryGit(root, ['merge-base', 'HEAD', branch]);
    return mergeBase ? { commit: mergeBase, label: `${branch} との分岐点`, real: true } : { error: `${branch} との分岐点が見つかりません` };
  };

  const untracked = async (root: string): Promise<ChangedFile[]> => {
    const paths = split0(await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).filter(Boolean);
    return Promise.all(
      paths.map(async (path): Promise<ChangedFile> => {
        try {
          const buf = await readFile(join(root, path));
          if (looksBinary(buf)) return { path, status: 'untracked', additions: 0, deletions: 0, binary: true };
          return { path, status: 'untracked', additions: buf.length > MAX_UNTRACKED_BYTES ? 0 : linesOf(buf.toString('utf8')).length, deletions: 0 };
        } catch {
          return { path, status: 'untracked', additions: 0, deletions: 0 };
        }
      }),
    );
  };

  /** between は git diff に渡す、比べる相手と、範囲ならその終わり。 */
  type Resolved = { root: string; between: string[]; set: ChangeSet };

  const load = async (conversation: string, base: DiffTarget): Promise<Resolved | undefined> => {
    const cwd = deps.cwdOf(conversation);
    if (cwd === undefined) return undefined;
    const empty = (error: string, root = cwd): Resolved => ({ root, between: [], set: { conversation, root, base, baseLabel: '', files: [], error } });
    let root: string;
    try {
      root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
    } catch (e) {
      return empty(`git のリポジトリではありません（${errorText(e)}）`);
    }
    const b = await resolveBase(root, base);
    if ('error' in b) return empty(b.error, root);
    const between = [b.commit, ...(b.to ? [b.to] : [])];
    try {
      const [names, nums, added] = await Promise.all([git(root, ['diff', ...DIFF_FLAGS, '--name-status', '-z', ...between, '--']), git(root, ['diff', ...DIFF_FLAGS, '--numstat', '-z', ...between, '--']), b.to ? [] : untracked(root)]);
      const counts = parseNumstat(nums);
      const tracked = parseNameStatus(names).map((r): ChangedFile => {
        const c = counts.get(r.path);
        return { ...r, additions: c?.additions ?? 0, deletions: c?.deletions ?? 0, ...(c?.binary ? { binary: true } : {}) };
      });
      const files = [...tracked, ...added].sort((x, y) => x.path.localeCompare(y.path));
      return { root, between, set: { conversation, root, base, baseLabel: b.label, ...(b.real ? { baseCommit: b.commit } : {}), files } };
    } catch (e) {
      return empty(`差分を読めませんでした（${errorText(e)}）`, root);
    }
  };

  /** 会話が無ければ undefined。 */
  const list = async (conversation: string, base: DiffTarget): Promise<ChangeSet | undefined> => (await load(conversation, base))?.set;

  /** 一覧に載っているファイルだけを読む。会話が無ければ undefined、一覧に無ければ UnknownFile。 */
  const file = async (conversation: string, base: DiffTarget, path: string): Promise<FileDiff | undefined> => {
    const r = await load(conversation, base);
    if (!r) return undefined;
    const f = r.set.files.find((x) => x.path === path);
    if (!f) throw new UnknownFile(r.set.error ?? `${path} は変更したファイルの一覧にありません`);
    const head = { path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}), status: f.status };
    if (f.status === 'untracked') {
      if (f.binary) return { ...head, binary: true, hunks: [] };
      const lines = linesOf(await readFile(join(r.root, f.path), 'utf8'));
      const shown = lines.slice(0, MAX_LINES).map((text, i): DiffLine => ({ kind: 'add', text, new: i + 1 }));
      return { ...head, binary: false, hunks: shown.length ? [{ header: `@@ -0,0 +1,${lines.length} @@`, lines: shown }] : [], ...(lines.length > MAX_LINES ? { truncated: true } : {}) };
    }
    const out = await git(r.root, ['diff', ...DIFF_FLAGS, '-U3', ...r.between, '--', ...(f.oldPath ? [f.oldPath] : []), f.path]);
    const parsed = parseUnified(out);
    return { ...head, binary: parsed.binary || f.binary === true, hunks: parsed.hunks, ...(parsed.truncated ? { truncated: true } : {}) };
  };

  const rootOf = async (conversation: string): Promise<string> => {
    const cwd = deps.cwdOf(conversation);
    const root = cwd === undefined ? undefined : await tryGit(cwd, ['rev-parse', '--show-toplevel']);
    if (!root) throw new Error('作業フォルダが git のリポジトリではありません。');
    return root;
  };

  /** 会話から届いた from と to を範囲に替える。どちらのコミットも範囲に含める。決められなければ理由を投げる。 */
  const range = async (conversation: string, from: string, to: string): Promise<DiffRange> => resolveRange(tryGit, await rootOf(conversation), from, to);

  /** 会話から届いた「比較元...比較先」を、今の分岐点からの範囲に固定する。頼んだ後にブランチが進んでも、見える中身を変えないため。 */
  const fork = async (conversation: string, from: string, to: string): Promise<DiffRange> => {
    const r = await resolveCompare(tryGit, await rootOf(conversation), from, to);
    return `${r.base}..${r.to}`;
  };

  /** 会話が無ければ undefined。取得済みのものだけを読み、fetch はしない。 */
  const branches = async (conversation: string): Promise<BranchList | undefined> => {
    const cwd = deps.cwdOf(conversation);
    if (cwd === undefined) return undefined;
    const read = async (prefix: string): Promise<string[]> => {
      const out = await git(cwd, ['for-each-ref', '--sort=-committerdate', `--count=${MAX_BRANCHES}`, '--format=%(refname)%09%(refname:short)', prefix]);
      // origin/HEAD は既定のブランチの別名なので並べない。
      return out.split('\n').flatMap((line) => {
        const [full = '', short = ''] = line.trim().split('\t');
        return short && !full.endsWith('/HEAD') ? [short] : [];
      });
    };
    try {
      const [local, remote] = await Promise.all([read('refs/heads'), read('refs/remotes')]);
      return { local, remote };
    } catch (e) {
      return { local: [], remote: [], error: `ブランチを読めませんでした（${errorText(e)}）` };
    }
  };

  return { list, file, range, fork, branches };
};

export type Changes = ReturnType<typeof createChanges>;

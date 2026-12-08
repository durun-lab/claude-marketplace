// エクスプローラーの素の TS。履歴・パス・並べ替え・表示の文字。窓ごとの状態は createNav が閉じ込め、モジュール直下に置かない。
import type { FileEntry } from '@durun-os/sdk';

export type SortKey = 'name' | 'size' | 'kind' | 'mtime';
export type Sort = { key: SortKey; desc: boolean };

/** 葉の保存値。いまのフォルダは Intent の target にも入れるが、戻る・進むの履歴と並べ方はここで持つ。 */
export type ExplorerState = { path: string; back: string[]; forward: string[]; sort: Sort };

const HISTORY_LIMIT = 100;
export const DEFAULT_SORT: Sort = { key: 'name', desc: false };

const isWindows = (path: string): boolean => /^[A-Za-z]:/.test(path) || path.startsWith('\\\\') || path.includes('\\');
const separatorOf = (path: string): string => (isWindows(path) ? '\\' : '/');

/** 入力を絶対パスの形に整える。「C:」は「C:\」にし、末尾の区切りは根以外で落とす。 */
export const normalizePath = (input: string): string => {
  const text = input.trim();
  if (/^[A-Za-z]:$/.test(text)) return `${text}\\`;
  if (text.length > 1 && /[\\/]$/.test(text) && !/^[A-Za-z]:[\\/]$/.test(text)) return text.replace(/[\\/]+$/, '');
  return text;
};

/** 1 つ上のフォルダ。根（C:\ と /）には上が無いので undefined。 */
export const parentOf = (path: string): string | undefined => {
  const p = normalizePath(path);
  if (p === '/' || /^[A-Za-z]:\\$/.test(p)) return undefined;
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (cut < 0) return undefined;
  const head = p.slice(0, cut);
  if (/^[A-Za-z]:$/.test(head)) return `${head}\\`;
  return head === '' ? '/' : head;
};

export const joinPath = (dir: string, name: string): string => (/[\\/]$/.test(dir) ? `${dir}${name}` : `${dir}${separatorOf(dir)}${name}`);

/** path へ移る。同じ場所なら履歴を変えない。移ると進む履歴は捨てる（ブラウザと同じ）。 */
export const navigate = (s: ExplorerState, to: string): ExplorerState => {
  const path = normalizePath(to);
  if (!path || path === s.path) return s;
  // 入口がまだ決まっていない（path が空）間の移動は、履歴に残さない。
  return { ...s, path, back: s.path ? [...s.back, s.path].slice(-HISTORY_LIMIT) : s.back, forward: [] };
};

export const goBack = (s: ExplorerState): ExplorerState => {
  const path = s.back[s.back.length - 1];
  return path === undefined ? s : { ...s, path, back: s.back.slice(0, -1), forward: [s.path, ...s.forward] };
};

export const goForward = (s: ExplorerState): ExplorerState => {
  const [path, ...rest] = s.forward;
  return path === undefined ? s : { ...s, path, back: [...s.back, s.path], forward: rest };
};

export const goUp = (s: ExplorerState): ExplorerState => {
  const up = parentOf(s.path);
  return up === undefined ? s : navigate(s, up);
};

/** 同じ列をもう一度押すと向きが逆になり、別の列なら昇順から始める。 */
export const toggleSort = (sort: Sort, key: SortKey): Sort => (sort.key === key ? { key, desc: !sort.desc } : { key, desc: false });

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : '';
};

/** 種類の欄の文字。XP に倣い、ファイルは拡張子から「TXT ファイル」と出す。 */
export const kindLabel = (e: FileEntry): string => {
  if (e.kind === 'dir') return 'ファイル フォルダー';
  if (e.kind === 'link') return 'ショートカット';
  const ext = extensionOf(e.name);
  return ext ? `${ext} ファイル` : 'ファイル';
};

const compareText = (a: string, b: string): number => a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' });

/** フォルダを先にし、そのうえで列の値で並べる。向きはフォルダの並びにも効くが、フォルダが先なのは変えない。 */
export const sortEntries = (entries: readonly FileEntry[], sort: Sort): FileEntry[] => {
  const value = (a: FileEntry, b: FileEntry): number => {
    if (sort.key === 'size') return a.size - b.size;
    if (sort.key === 'mtime') return a.mtime - b.mtime;
    if (sort.key === 'kind') return compareText(kindLabel(a), kindLabel(b));
    return 0;
  };
  const sign = sort.desc ? -1 : 1;
  return [...entries].sort((a, b) => {
    if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
    return sign * (value(a, b) || compareText(a.name, b.name));
  });
};

const UNITS = ['KB', 'MB', 'GB', 'TB'];

/** XP の「サイズ」の欄と同じく、1 KB 未満も KB で出す。フォルダは空にする。 */
export const formatSize = (e: FileEntry): string => {
  if (e.kind === 'dir') return '';
  let n = Math.max(1, Math.ceil(e.size / 1024));
  let unit = 0;
  while (n >= 1024 && unit < UNITS.length - 1) {
    n = Math.ceil(n / 1024);
    unit++;
  }
  return `${n.toLocaleString('ja-JP')} ${UNITS[unit]}`;
};

const two = (n: number): string => String(n).padStart(2, '0');

export const formatTime = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** 窓 1 枚の閲覧の状態。購読で画面とコマンドの両方が同じ値を見る。 */
export const createNav = (initial: ExplorerState) => {
  let state = initial;
  const listeners = new Set<(s: ExplorerState) => void>();
  const apply = (f: (s: ExplorerState) => ExplorerState): void => {
    const next = f(state);
    if (next === state) return;
    state = next;
    for (const fn of listeners) fn(state);
  };
  return {
    get: () => state,
    subscribe: (fn: (s: ExplorerState) => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    go: (path: string) => apply((s) => navigate(s, path)),
    back: () => apply(goBack),
    forward: () => apply(goForward),
    up: () => apply(goUp),
    sortBy: (key: SortKey) => apply((s) => ({ ...s, sort: toggleSort(s.sort, key) })),
  };
};

export type Nav = ReturnType<typeof createNav>;

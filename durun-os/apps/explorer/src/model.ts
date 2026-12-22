// エクスプローラーの素の TS。履歴・パス・並べ替え・表示の文字。窓ごとの状態は createNav が閉じ込め、モジュール直下に置かない。
import type { FileEntry } from '@durun-os/sdk';

export type SortKey = 'name' | 'size' | 'kind' | 'mtime';
export type Sort = { key: SortKey; desc: boolean };

/** 葉の保存値。いまのフォルダは Intent の target にも入れるが、戻る・進むの履歴と並べ方はここで持つ。 */
export type ColumnWidths = Record<SortKey, number>;
export type ExplorerState = { path: string; back: string[]; forward: string[]; sort: Sort; /** 左の「場所」の欄の幅。 */ side: number; widths: ColumnWidths; /** 右のプレビューの欄の幅。 */ preview: number };

const HISTORY_LIMIT = 100;
export const DEFAULT_SORT: Sort = { key: 'name', desc: false };
export const DEFAULT_SIDE = 160;
export const DEFAULT_PREVIEW = 260;
const MIN_PREVIEW = 120;
const MAX_PREVIEW = 1200;
export const DEFAULT_WIDTHS: ColumnWidths = { name: 200, size: 70, kind: 120, mtime: 130 };
/** プレビューを出している間の初めの幅。名前・サイズ・種類が、既定の窓の一覧に収まる。 */
const PREVIEW_SIDE = 120;
const PREVIEW_WIDTHS: ColumnWidths = { name: 165, size: 55, kind: 115, mtime: 130 };
const MIN_COLUMN = 40;
const MAX_COLUMN = 1200;
const MIN_SIDE = 80;
const MAX_SIDE = 480;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(n)));
export const clampColumn = (n: number): number => clamp(n, MIN_COLUMN, MAX_COLUMN);
export const clampSide = (n: number): number => clamp(n, MIN_SIDE, MAX_SIDE);
export const clampPreview = (n: number): number => clamp(n, MIN_PREVIEW, MAX_PREVIEW);

export const initialState = (path: string): ExplorerState => ({ path, back: [], forward: [], sort: DEFAULT_SORT, side: DEFAULT_SIDE, widths: DEFAULT_WIDTHS, preview: DEFAULT_PREVIEW });

/** 画面に出す幅。プレビューを出している間は、人間が変えていない幅だけを狭める。 */
export const shownLayout = (s: ExplorerState, preview: boolean): { side: number; widths: ColumnWidths } => {
  const untouched = (Object.keys(DEFAULT_WIDTHS) as SortKey[]).every((k) => s.widths[k] === DEFAULT_WIDTHS[k]);
  return { side: preview && s.side === DEFAULT_SIDE ? PREVIEW_SIDE : s.side, widths: preview && untouched ? PREVIEW_WIDTHS : s.widths };
};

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

/** 窓の見出し。XP と同じく、いまのフォルダの名前。ドライブは「C:」、根は「/」。 */
export const folderTitle = (path: string): string => {
  const p = normalizePath(path);
  if (!p) return '';
  if (/^[A-Za-z]:\\?$/.test(p)) return p.slice(0, 2);
  if (p === '/') return p;
  return p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1) || p;
};

/** 版を上げると、前の版で書いた値がすべて migrate の確かめを通る。 */
export const STATE_VERSION = 4;

const SORT_KEYS: readonly SortKey[] = ['name', 'size', 'kind', 'mtime'];
const isStrings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isSort = (v: Partial<Sort> | undefined): boolean => SORT_KEYS.includes(v?.key as SortKey) && typeof v?.desc === 'boolean';
const isWidths = (v: Partial<ColumnWidths> | undefined): boolean => SORT_KEYS.every((k) => typeof v?.[k] === 'number');

/** 保存値を読み替える。版 1 は列と欄の幅、版 2 はプレビューの幅を持たないので既定を足す。形が違えば捨てて、初期状態で開く。 */
export const migrateState = (old: unknown, from: number): ExplorerState | undefined => {
  const s = old as Partial<ExplorerState> | null | undefined;
  if (from < 1 || from >= STATE_VERSION) return undefined;
  if (typeof s?.path !== 'string' || !isStrings(s.back) || !isStrings(s.forward) || !isSort(s.sort)) return undefined;
  const { path, back, forward, sort } = s as ExplorerState;
  if (from === 1) return { path, back, forward, sort, side: DEFAULT_SIDE, widths: DEFAULT_WIDTHS, preview: DEFAULT_PREVIEW };
  const { side, widths, preview = DEFAULT_PREVIEW } = s;
  if (typeof side !== 'number' || !isWidths(widths) || typeof preview !== 'number') return undefined;
  return { path, back, forward, sort, side, widths: widths as ColumnWidths, preview };
};

/** フォルダ オプションの表示の値。 */
export type ViewOptions = { showHidden: boolean; showExtensions: boolean };

/** 隠しファイル（名前が . で始まるもの）は showHidden が偽なら隠す。 */
export const visibleEntries = (entries: readonly FileEntry[], o: ViewOptions): FileEntry[] => entries.filter((e) => o.showHidden || !e.hidden);

/** 一覧に出す名前。拡張子を隠すのはファイルだけで、先頭が . の名前は拡張子と見なさない。 */
export const displayName = (e: FileEntry, showExtensions: boolean): string => {
  if (showExtensions || e.kind !== 'file') return e.name;
  const dot = e.name.lastIndexOf('.');
  return dot > 0 ? e.name.slice(0, dot) : e.name;
};

/** 選んでいる項目の名前と、範囲選択の起点。 */
export type Selection = { names: ReadonlySet<string>; anchor?: string };
export const NO_SELECTION: Selection = { names: new Set() };

/** クリックでの選び方。Ctrl で足し引き、Shift で起点からの範囲（Ctrl も押していれば今の選択に足す）。order は見えている順の名前。 */
export const pickSelection = (sel: Selection, order: readonly string[], name: string, mod: { ctrl?: boolean; shift?: boolean } = {}): Selection => {
  if (mod.shift) {
    const from = sel.anchor !== undefined ? order.indexOf(sel.anchor) : -1;
    const to = order.indexOf(name);
    if (from >= 0 && to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
      return { names: new Set(mod.ctrl ? [...sel.names, ...range] : range), anchor: sel.anchor };
    }
  }
  if (mod.ctrl) {
    const names = new Set(sel.names);
    if (!names.delete(name)) names.add(name);
    return { names, anchor: name };
  }
  return { names: new Set([name]), anchor: name };
};

export const selectAll = (order: readonly string[]): Selection => ({ names: new Set(order), anchor: order[0] });

/** 表示中に無くなった名前を選択から外す。 */
export const pruneSelection = (sel: Selection, order: readonly string[]): Selection => {
  const live = new Set(order);
  const names = [...sel.names].filter((n) => live.has(n));
  return names.length === sel.names.size ? sel : { names: new Set(names), anchor: sel.anchor && live.has(sel.anchor) ? sel.anchor : undefined };
};

/** ステータスバーの合計。XP に倣い、1 KB 未満はバイト、以上は有効数字 3 桁ほどで単位を付ける。 */
export const formatTotal = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} バイト`;
  let n = bytes / 1024;
  let unit = 0;
  while (n >= 1024 && unit < UNITS.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n >= 100 ? Math.round(n) : Number(n.toPrecision(3))} ${UNITS[unit]}`;
};

/** ステータスバーの 2 欄。選んでいなければ項目の数、選んでいれば選んだ数と、ファイルの合計サイズ。 */
export const statusFields = (entries: readonly FileEntry[], sel: Selection): { count: string; size: string } => {
  const chosen = entries.filter((e) => sel.names.has(e.name));
  if (!chosen.length) return { count: `${entries.length} 個のオブジェクト`, size: '' };
  const files = chosen.filter((e) => e.kind !== 'dir');
  return { count: `${chosen.length} 個のオブジェクトを選択`, size: files.length ? formatTotal(files.reduce((n, e) => n + e.size, 0)) : '' };
};

/** プレビューに出す項目。1 つだけ選んでいるときのもの。 */
export const previewTarget = (entries: readonly FileEntry[], sel: Selection): FileEntry | undefined => (sel.names.size === 1 ? entries.find((e) => sel.names.has(e.name)) : undefined);

/** お気に入りの数の上限。メニューは縦に送れないので、画面に収まる数にする。 */
export const FAVORITES_MAX = 30;

/** 設定の値（JSON の配列の文字列）を読む。読めなければ空。 */
export const parseFavorites = (raw: unknown): string[] => {
  try {
    const list: unknown = JSON.parse(typeof raw === 'string' ? raw : '');
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string' && p !== '') : [];
  } catch {
    return [];
  }
};

/** 同じフォルダかを比べる鍵。Windows のパスは大文字と小文字、区切りの向きを区別しない。 */
const folderKey = (path: string): string => {
  const p = normalizePath(path);
  return isWindows(p) ? p.replaceAll('/', '\\').toLowerCase() : p;
};

export const isFavorite = (list: readonly string[], path: string): boolean => list.some((p) => folderKey(p) === folderKey(path));

export const addFavorite = (list: readonly string[], path: string): string[] => (!path || isFavorite(list, path) || list.length >= FAVORITES_MAX ? [...list] : [...list, normalizePath(path)]);

export const removeFavorite = (list: readonly string[], path: string): string[] => list.filter((p) => folderKey(p) !== folderKey(path));

/** メニューに出す名前。フォルダの名前にし、同じ名前が重なるものは区別できるようにパスを出す。 */
export const favoriteLabels = (list: readonly string[]): { path: string; label: string }[] => {
  const names = list.map(folderTitle);
  return list.map((path, i) => ({ path, label: names.indexOf(names[i]!) === names.lastIndexOf(names[i]!) ? names[i]! : path }));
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
    setSort: (key: SortKey) => apply((s) => (s.sort.key === key ? s : { ...s, sort: { key, desc: false } })),
    /** shown は画面に出ている幅。1 列を変えても、ほかの列が見えている幅のまま残るようにする。 */
    setWidth: (key: SortKey, w: number, shown?: ColumnWidths) => apply((s) => ((shown ?? s.widths)[key] === clampColumn(w) ? s : { ...s, widths: { ...(shown ?? s.widths), [key]: clampColumn(w) } })),
    setSide: (w: number) => apply((s) => (s.side === clampSide(w) ? s : { ...s, side: clampSide(w) })),
    setPreview: (w: number) => apply((s) => (s.preview === clampPreview(w) ? s : { ...s, preview: clampPreview(w) })),
  };
};

export type Nav = ReturnType<typeof createNav>;

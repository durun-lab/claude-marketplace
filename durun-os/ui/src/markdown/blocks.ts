// 資料と会話の返答の Markdown の読み手。CommonMark と GFM のうち、報告に要る書き方だけを読む。
// 読まない書き方（HTML、参照リンク、下線の見出しなど）は、消さずに文字のまま段落に残す。
import { type Inline, parseInline } from './inline.ts';
import { MAX_BODY, MAX_DEPTH, MAX_FILLED_CELLS, MAX_NODES } from './limits.ts';

export type Align = 'left' | 'center' | 'right' | undefined;
export type ListItem = { checked?: boolean; blocks: Block[] };
export type Block =
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; loose: boolean; items: ListItem[] }
  | { type: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

/** filled は本文の全部で埋めたセルの数。引用や箇条書きの中の表も同じ数に足す。live は、最後の行がまだ書き途中であること。 */
type Scope = { depth: number; live: boolean; total: { filled: number } };
/** 中の行の終わりが本文の終わりと同じときだけ、中の最後の行も書き途中とみなす。 */
const deeper = (s: Scope, atEnd: boolean): Scope => ({ ...s, depth: s.depth + 1, live: s.live && atEnd });

type Taken = { block: Block; next: number };
type Fence = { mark: string; size: number; indent: number };
type Marker = { kind: string; indent: number; offset: number; number: number; rest: string };

const TAB = 4;
/** これ以上の字下げは、見出しや箇条書きの印ではなく、字下げのコードとみなす（CommonMark と同じ）。 */
const CODE_INDENT = 4;
/** 親の印からこれだけ下げた印は、子の箇条書きとみなす。「1. 」の下を 2 つだけ下げる書き方も読む。 */
const CHILD_INDENT = 2;

const isBlank = (line: string): boolean => line.trim() === '';

const indentOf = (line: string): number => {
  let n = 0;
  for (const c of line) {
    if (c === ' ') n++;
    else if (c === '\t') n += TAB - (n % TAB);
    else break;
  }
  return n;
};

/** 行頭の空白を n 桁まで外す。途中で切れるタブは、残りを空白にする。 */
const dedent = (line: string, n: number): string => {
  const width = indentOf(line);
  if (n <= 0) return line;
  let at = 0;
  let col = 0;
  while (at < line.length && col < Math.min(n, width)) col += line[at++] === '\t' ? TAB - (col % TAB) : 1;
  return ' '.repeat(col - Math.min(n, width)) + line.slice(at);
};

const fenceOf = (line: string): Fence | undefined => {
  const m = /^(`{3,}|~{3,})(.*)$/.exec(line.trim());
  if (!m || indentOf(line) >= CODE_INDENT || (m[1]?.startsWith('`') && m[2]?.includes('`'))) return undefined;
  return { mark: (m[1] as string)[0] as string, size: (m[1] as string).length, indent: indentOf(line) };
};

const closesFence = (line: string, f: Fence): boolean => {
  const s = line.trim();
  return s.length >= f.size && s === f.mark.repeat(s.length);
};

const headingOf = (line: string): Block | undefined => {
  const m = /^(#{1,6})(?:[ \t]+(.*))?$/.exec(line.trim());
  if (!m || indentOf(line) >= CODE_INDENT) return undefined;
  const text = (m[2] ?? '').trim();
  let end = text.length;
  while (text[end - 1] === '#') end--;
  // 閉じの # は、前に空白があるときだけ飾りとみなす。「C#」の # は残す。
  const bare = text.slice(0, end);
  return { type: 'heading', level: (m[1] as string).length, children: parseInline(bare === '' || /\s$/.test(bare) ? bare.trim() : text) };
};

const isRule = (line: string): boolean => {
  const s = line.replace(/\s/g, '');
  return indentOf(line) < CODE_INDENT && s.length >= 3 && '-*_'.includes(s[0] as string) && s === (s[0] as string).repeat(s.length);
};

const isQuote = (line: string): boolean => indentOf(line) < CODE_INDENT && line.trimStart().startsWith('>');

const markerOf = (line: string): Marker | undefined => {
  const indent = indentOf(line);
  const body = line.trimStart();
  const m = /^(?:([-*+])|(\d{1,9})([.)]))(?=\s|$)/.exec(body);
  if (!m || isRule(line)) return undefined;
  const width = m[0].length;
  const gap = indentOf(body.slice(width));
  // 印のあとの空白が多いときは、1 つだけが区切りで、残りは字下げのコード。
  const space = isBlank(body.slice(width)) || gap > CODE_INDENT ? 1 : gap;
  return { kind: m[1] ?? (m[3] as string), indent, offset: indent + width + space, number: Number(m[2] ?? 1), rest: dedent(body.slice(width), space) };
};

/** 段落を途中で切ってよい箇条書きの印か。「2026. 」のような行頭の数で切らないよう、番号は 1 から始まるものだけ。 */
const interrupts = (line: string): boolean => {
  const m = markerOf(line);
  return !!m && m.indent < CODE_INDENT && !isBlank(m.rest) && m.number === 1;
};

/** 表の行をセルに分ける。逆斜線を付けた縦棒は文字にする（GFM と同じ）。 */
const cellsOf = (line: string): string[] => {
  const cells = [''];
  const s = line.trim();
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') cells[cells.length - 1] += s[++i];
    else if (s[i] === '\\' && i + 1 < s.length) cells[cells.length - 1] += `\\${s[++i]}`;
    else if (s[i] === '|') cells.push('');
    else cells[cells.length - 1] += s[i];
  }
  if (s.startsWith('|')) cells.shift();
  if (cells.length > 1 && cells.at(-1) === '') cells.pop();
  return cells.map((c) => c.trim());
};

const alignOf = (cell: string): Align => {
  if (cell.endsWith(':')) return cell.startsWith(':') ? 'center' : 'right';
  return cell.startsWith(':') ? 'left' : undefined;
};

/** 見出しの行と区切りの行のセルの数が揃うときだけ、表とみなす。 */
const tableHead = (lines: readonly string[], at: number, live: boolean): { head: string[]; align: Align[] } | undefined => {
  const line = lines[at] ?? '';
  const under = lines[at + 1] ?? '';
  if (!line.includes('|') || !under.includes('|') || indentOf(line) >= CODE_INDENT) return undefined;
  const marks = cellsOf(under);
  // 区切りの行を書いている間に、段落から表へ見た目が変わらないよう、書きかけの区切りも表とみなす。
  if (live && at + 2 === lines.length && /^\s*\|[\s|:-]*$/.test(under)) return { head: cellsOf(line), align: [] };
  if (!marks.every((c) => /^:?-+:?$/.test(c))) return undefined;
  const head = cellsOf(line);
  return head.length === marks.length ? { head, align: marks.map(alignOf) } : undefined;
};

const startsBlock = (lines: readonly string[], at: number, live = false): boolean => {
  const line = lines[at] as string;
  return !!fenceOf(line) || !!headingOf(line) || isRule(line) || isQuote(line) || interrupts(line) || !!tableHead(lines, at, live);
};

const takeFence = (lines: readonly string[], at: number, f: Fence): Taken => {
  let end = at + 1;
  while (end < lines.length && !closesFence(lines[end] as string, f)) end++;
  return { block: { type: 'code', text: lines.slice(at + 1, end).map((l) => dedent(l, f.indent)).join('\n') }, next: end + 1 };
};

const takeIndented = (lines: readonly string[], at: number): Taken => {
  let end = at;
  while (end < lines.length && (isBlank(lines[end] as string) || indentOf(lines[end] as string) >= CODE_INDENT)) end++;
  return { block: { type: 'code', text: lines.slice(at, end).map((l) => dedent(l, CODE_INDENT)).join('\n').trimEnd() }, next: end };
};

const takeQuote = (lines: readonly string[], at: number, scope: Scope): Taken => {
  let end = at;
  while (end < lines.length && isQuote(lines[end] as string)) end++;
  const inner = lines.slice(at, end).map((l) => l.trimStart().slice(1).replace(/^ /, ''));
  return { block: { type: 'quote', blocks: parseBlocks(inner, deeper(scope, end === lines.length)) }, next: end };
};

const takeTable = (lines: readonly string[], at: number, t: { head: string[]; align: Align[] }, scope: Scope): Taken => {
  const width = t.head.length;
  const rows: string[][] = [];
  let filled = 0;
  let end = at + 2;
  // 縦棒の無い行は、空行を挟まずに続けた文とみなして表を閉じる。
  for (; end < lines.length && lines[end]?.includes('|'); end++) {
    if (fenceOf(lines[end] as string) || isQuote(lines[end] as string)) break;
    const cells = cellsOf(lines[end] as string);
    rows.push(cells);
    filled += Math.max(0, width - cells.length);
  }
  const wide = filled > MAX_FILLED_CELLS;
  if (!wide) scope.total.filled += filled;
  // 列の多い見出しに短い行を並べると、小さい本文から大量のセルができるので、表にせず文字で出す。
  if (wide || scope.total.filled > MAX_NODES) return { block: { type: 'paragraph', children: [{ type: 'text', text: lines.slice(at, end).join('\n') }] }, next: end };
  // 多すぎるセルは捨てず、最後の列に文字のまま残す。
  const fit = (cells: string[]): Inline[][] => Array.from({ length: width }, (_, i) => parseInline(i === width - 1 ? cells.slice(i).join(' | ') : (cells[i] ?? '')));
  return { block: { type: 'table', align: t.align, head: t.head.map(parseInline), rows: rows.map(fit) }, next: end };
};

/** 項目に続く行をどこまで含めるか。空行のあとは、字下げした行だけが同じ項目に入る。 */
const itemEnd = (lines: readonly string[], at: number, m: Marker): number => {
  let fence = fenceOf(m.rest);
  let end = at + 1;
  let lazy = !fence && !isBlank(m.rest);
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (isBlank(line)) {
      lazy = false;
      continue;
    }
    const child = markerOf(line);
    const inside = indentOf(line) >= m.offset || (!!child && child.indent >= m.indent + CHILD_INDENT);
    if (!inside && !(lazy && !child && !startsBlock(lines, i))) break;
    const body = dedent(line, m.offset);
    if (fence) fence = closesFence(body, fence) ? undefined : fence;
    else fence = fenceOf(body);
    lazy = !fence && !fenceOf(body);
    end = i + 1;
  }
  return end;
};

/** 続きの行から外す字下げの桁。子の箇条書きの印が項目の文の位置とずれていても、印どうしの上下を保つ。 */
const itemIndent = (lines: readonly string[], m: Marker): number => {
  const filled = lines.filter((l) => !isBlank(l) && indentOf(l) > m.indent);
  const least = Math.min(...filled.map(indentOf).concat(Number.MAX_SAFE_INTEGER));
  const first = filled[0];
  return first !== undefined && (least < m.offset || markerOf(first)) ? least : m.offset;
};

const itemOf = (m: Marker, more: readonly string[], scope: Scope): ListItem => {
  const cut = itemIndent(more, m);
  const task = /^\[([ xX])\]\s+(?=\S)/.exec(m.rest);
  const first = task ? m.rest.slice(task[0].length) : m.rest;
  const blocks = parseBlocks([first, ...more.map((l) => dedent(l, cut))], scope);
  return task ? { checked: task[1] !== ' ', blocks } : { blocks };
};

const takeList = (lines: readonly string[], at: number, first: Marker, scope: Scope): Taken => {
  const items: ListItem[] = [];
  let loose = false;
  let next = at;
  for (let m: Marker | undefined = first; m && m.kind === first.kind && m.indent < first.indent + CHILD_INDENT; ) {
    const end = itemEnd(lines, next, m);
    items.push(itemOf(m, lines.slice(next + 1, end), deeper(scope, end === lines.length)));
    next = end;
    while (next < lines.length && isBlank(lines[next] as string)) next++;
    m = next < lines.length ? markerOf(lines[next] as string) : undefined;
    if (next > end && m?.kind === first.kind) loose = true;
  }
  return { block: { type: 'list', ordered: !'-*+'.includes(first.kind), start: first.number, loose, items }, next };
};

const takeParagraph = (lines: readonly string[], at: number, live: boolean): Taken => {
  let end = at + 1;
  while (end < lines.length && !isBlank(lines[end] as string) && !startsBlock(lines, end, live)) end++;
  return { block: { type: 'paragraph', children: parseInline(lines.slice(at, end).map((l) => l.trim()).join('\n')) }, next: end };
};

const take = (lines: readonly string[], at: number, scope: Scope): Taken => {
  const line = lines[at] as string;
  if (scope.depth > MAX_DEPTH) return { block: { type: 'paragraph', children: [{ type: 'text', text: lines.slice(at).join('\n') }] }, next: lines.length };
  if (indentOf(line) >= CODE_INDENT) return takeIndented(lines, at);
  const fence = fenceOf(line);
  if (fence) return takeFence(lines, at, fence);
  const heading = headingOf(line);
  if (heading) return { block: heading, next: at + 1 };
  if (isRule(line)) return { block: { type: 'rule' }, next: at + 1 };
  if (isQuote(line)) return takeQuote(lines, at, scope);
  const marker = markerOf(line);
  if (marker) return takeList(lines, at, marker, scope);
  const table = tableHead(lines, at, scope.live);
  return table ? takeTable(lines, at, table, scope) : takeParagraph(lines, at, scope.live);
};

/** filled は、その塊までに埋めたセルの合計。 */
type Placed = { block: Block; start: number; filled: number };

/** from 行目から読み、塊ごとに始まりの行を添える。 */
const placeBlocks = (lines: readonly string[], from: number, scope: Scope): Placed[] => {
  const placed: Placed[] = [];
  for (let at = from; at < lines.length; ) {
    if (isBlank(lines[at] as string)) {
      at++;
      continue;
    }
    const { block, next } = take(lines, at, scope);
    placed.push({ block, start: at, filled: scope.total.filled });
    at = next;
  }
  return placed;
};

const parseBlocks = (lines: readonly string[], scope: Scope): Block[] => placeBlocks(lines, 0, scope).map((p) => p.block);

const inlineCount = (nodes: readonly Inline[]): number => nodes.reduce((n, x) => n + 1 + ('children' in x ? inlineCount(x.children) : 0), 0);

/** 描くときにできる要素の、おおよその数。 */
const blockCount = (blocks: readonly Block[]): number =>
  blocks.reduce((n, b) => {
    if ('children' in b) return n + 1 + inlineCount(b.children);
    if (b.type === 'quote') return n + 1 + blockCount(b.blocks);
    if (b.type === 'list') return n + 1 + b.items.reduce((m, i) => m + 1 + blockCount(i.blocks), 0);
    if (b.type === 'table') return n + 1 + [b.head, ...b.rows].reduce((m, r) => m + 1 + r.reduce((k, c) => k + 1 + inlineCount(c), 0), 0);
    return n + 1;
  }, 0);

/** nodes は、その塊までの要素の合計。 */
type Entry = Placed & { nodes: number };
type Last = { body: string; lines: number; entries: Entry[] };

/** 塊の終わりを決めるのに、次の塊の最初の行と、その次の行（表の区切り）まで見る。 */
const LOOKAHEAD = 2;

/** 前の本文の続きを読むとき、読み直さなくてよい塊。次の塊の始まりが書き終えた行にあれば、塊はもう変わらない。 */
const settled = ({ lines, entries }: Last): Entry[] => {
  const open = entries.findIndex((_, i) => (entries[i + 1]?.start ?? lines) + LOOKAHEAD >= lines);
  return open < 0 ? entries : entries.slice(0, open);
};

/**
 * 1 つの本文を、書き足されるたびに読む読み手。変わらない塊は前と同じ物を返すので、描く側も描き直さずに済む。
 * どんな本文でも例外を投げず、整形の限りを超えたら undefined を返す。live は、本文がまだ書き途中であること。
 */
export const createMarkdownReader = () => {
  let last: Last | undefined;
  return (body: string, live = false): Block[] | undefined => {
    if (body.length > MAX_BODY) return (last = undefined);
    const lines = body.split(/\r\n?|\n/);
    const entries = last && body.startsWith(last.body) ? settled(last) : [];
    const from = last && entries.length ? (last.entries[entries.length]?.start ?? lines.length) : 0;
    const scope: Scope = { depth: 0, live, total: { filled: entries.at(-1)?.filled ?? 0 } };
    let nodes = entries.at(-1)?.nodes ?? 0;
    for (const p of placeBlocks(lines, from, scope)) entries.push({ ...p, nodes: (nodes += blockCount([p.block])) });
    last = { body, lines: lines.length, entries };
    return scope.total.filled > MAX_NODES || nodes > MAX_NODES ? undefined : entries.map((e) => e.block);
  };
};

/** 書き終えた本文を 1 度だけ読む。 */
export const parseMarkdown = (body: string): Block[] | undefined => createMarkdownReader()(body);

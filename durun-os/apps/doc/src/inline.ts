// 行内の Markdown の読み手。描く木だけを返し、HTML の文字列は作らない。読めない書き方は文字のまま残す。
import { visibleText } from '@durun-os/sdk/text';
import { LINK_SCAN_MAX, MAX_NEST } from './limits.ts';

/** link の host は、文が別の行き先に見えるときだけ付く、本当の行き先のホスト。 */
export type Inline =
  | { type: 'text' | 'code'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'link'; href: string; host?: string; children: Inline[] }
  | { type: 'br' };

type Delim = { type: 'delim'; mark: string; size: number; count: number; opens: boolean; closes: boolean };
/** depth は、中でいちばん深い強調の段の数。 */
type Frame = { delim?: Delim; children: Inline[]; depth: number };
type Read = { node: Inline | Delim; end: number };


const ESCAPABLE = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}_]/u;
const ASCII_WORD = /[A-Za-z0-9_]/;
// 日本語の文では URL の直後に文が続くので、URL に使える ASCII の文字だけを URL とみなす。
const BARE_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+/iy;
const ANGLE_URL = /<(https?:\/\/[^\s<>]+)>/iy;
const TITLE = /^\s+(?:"[^"]*"|'[^']*'|\([^()]*\))\s*$/;

/** 開いてよい URL を、開く形に直して返す。http と https の絶対 URL だけを通す。 */
export const safeUrl = (raw: string): string | undefined => {
  if (!/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
};

const DOMAIN = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?=[:/?#]|$)/u;

const plainText = (nodes: readonly Inline[]): string => nodes.map((n) => ('text' in n ? n.text : 'children' in n ? plainText(n.children) : ' ')).join('');

/** URL かドメインに見える文のホスト。見えなければ undefined、見えても URL として読めなければ空。 */
const shownHost = (text: string): string | undefined => {
  const s = text.trim();
  const full = /^https?:\/\//i.test(s) ? s : DOMAIN.test(s) ? `https://${s}` : undefined;
  if (full === undefined) return undefined;
  return URL.canParse(full) ? new URL(full).host : '';
};

const revealed = (nodes: readonly Inline[]): Inline[] =>
  nodes.map((n) => ('text' in n ? { ...n, text: visibleText(n.text) } : 'children' in n ? { ...n, children: revealed(n.children) } : n));

/** リンクを作る。文は会話が自由に書けるので、行き先と違う URL に見せたり、見えない文字で並びを変えたりできないようにする。 */
const linkOf = (href: string, children: readonly Inline[]): Inline => {
  const shown = shownHost(plainText(children));
  const { host } = new URL(href);
  return { type: 'link', href, ...(shown === undefined || shown === host ? {} : { host }), children: revealed(children) };
};

const runLength = (text: string, at: number): number => {
  let end = at;
  while (text[end] === text[at]) end++;
  return end - at;
};

/** 文字を足す。隣り合う文字は 1 つにまとめる。 */
const pushText = (into: Inline[], text: string): void => {
  const last = into.at(-1);
  if (last?.type === 'text') into[into.length - 1] = { type: 'text', text: last.text + text };
  else if (text) into.push({ type: 'text', text });
};

const append = (into: Inline[], nodes: readonly Inline[]): void => {
  for (const n of nodes) {
    if (n.type === 'text') pushText(into, n.text);
    else into.push(n);
  }
};

/** 文末の句読点と、開いていない閉じ括弧は、URL ではなく文の側に残す。 */
const trimUrl = (raw: string): string => {
  let end = raw.length;
  let extra = raw.split(')').length - raw.split('(').length;
  while (end > 0) {
    const c = raw[end - 1] as string;
    if (c === ')' && extra > 0) extra--;
    else if (!/[.,:;!?'*_~]/.test(c)) break;
    end--;
  }
  return raw.slice(0, end);
};

const readBareUrl = (text: string, at: number): Read | undefined => {
  if (at > 0 && ASCII_WORD.test(text[at - 1] as string)) return undefined;
  BARE_URL.lastIndex = at;
  const found = BARE_URL.exec(text)?.[0];
  if (!found) return undefined;
  const shown = trimUrl(found);
  const href = found.length <= LINK_SCAN_MAX ? safeUrl(shown) : undefined;
  // URL として読めないひと続きは、中を読み直さずに文字で出す。
  if (!href) return { node: { type: 'text', text: found }, end: at + found.length };
  return { node: linkOf(href, [{ type: 'text', text: shown }]), end: at + shown.length };
};

const readAngleUrl = (text: string, at: number): Read | undefined => {
  ANGLE_URL.lastIndex = at;
  const m = ANGLE_URL.exec(text);
  const href = m?.[1] && safeUrl(m[1]);
  return m && href ? { node: linkOf(href, [{ type: 'text', text: m[1] as string }]), end: at + m[0].length } : undefined;
};

/** 閉じる印が無い長さは dead に覚え、同じ長さを何度も探さない。 */
const readCode = (text: string, at: number, dead: Set<number>): Read | undefined => {
  const size = runLength(text, at);
  if (dead.has(size)) return undefined;
  for (let i = text.indexOf('`', at + size); i >= 0; i = text.indexOf('`', i)) {
    const n = runLength(text, i);
    if (n === size) {
      const body = text.slice(at + size, i).replaceAll('\n', ' ');
      const padded = body.startsWith(' ') && body.endsWith(' ') && body.trim() !== '';
      return { node: { type: 'code', text: padded ? body.slice(1, -1) : body }, end: i + n };
    }
    i += n;
  }
  dead.add(size);
  return undefined;
};

/** at の開き括弧に合う閉じ括弧の位置。コードの中と、逆斜線を付けた括弧は数えない。 */
const closing = (text: string, at: number, open: string, close: string): number => {
  const scope = text.slice(0, at + LINK_SCAN_MAX);
  const dead = new Set<number>();
  let depth = 0;
  for (let i = at; i < scope.length; i++) {
    const c = scope[i];
    if (c === '\\') i++;
    else if (c === '`' && open === '[') i = (readCode(scope, i, dead)?.end ?? i + runLength(scope, i)) - 1;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  return -1;
};

/** 括弧の中の「URL "題"」から URL を取り出す。題は使わない。 */
const destination = (inside: string): string | undefined => {
  const s = inside.trim();
  const m = s.startsWith('<') ? /^<([^<>\n]*)>/.exec(s) : /^\S+/.exec(s);
  if (!m) return undefined;
  const rest = s.slice(m[0].length);
  return rest === '' || TITLE.test(rest) ? (m[1] ?? m[0]).replace(/\\([!-/:-@[-`{-~])/g, '$1') : undefined;
};

/** リンクと画像。画像は読み込まずリンクにする。開けない URL は、書いてあるとおりの文字で出す。 */
const readLink = (text: string, at: number, inLink: boolean): Read | undefined => {
  const image = text[at] === '!';
  if (inLink && !image) return undefined;
  const open = image ? at + 1 : at;
  const labelEnd = closing(text, open, '[', ']');
  if (labelEnd < 0 || text[labelEnd + 1] !== '(') return undefined;
  const end = closing(text, labelEnd + 1, '(', ')');
  if (end < 0) return undefined;
  const raw = destination(text.slice(labelEnd + 2, end));
  if (raw === undefined) return undefined;
  const label = text.slice(open + 1, labelEnd);
  // リンクの中の画像（バッジなど）は、外のリンクの文にする。
  if (inLink) return { node: { type: 'text', text: label || raw }, end: end + 1 };
  const href = safeUrl(raw);
  if (!href) return { node: { type: 'text', text: text.slice(at, end + 1) }, end: end + 1 };
  const children: Inline[] = image ? [{ type: 'text', text: label || raw }] : parse(label || raw, true);
  return { node: linkOf(href, children), end: end + 1 };
};

/**
 * 強調の印。CommonMark は前後の約物も見るので「**「重要」**です」が強調にならない。
 * 日本語の文で読めるよう、* と ~ は空白だけを見る。_ は識別子（snake_case）を守るため、語の途中では効かせない。
 */
const readDelim = (text: string, at: number): Read => {
  const mark = text[at] as string;
  const count = runLength(text, at);
  const end = at + count;
  const before = text[at - 1] ?? ' ';
  const after = text[end] ?? ' ';
  const under = mark === '_';
  const usable = mark !== '~' || count === 2;
  const opens = usable && !/\s/.test(after) && !(under && WORD.test(before));
  const closes = usable && !/\s/.test(before) && !(under && WORD.test(after));
  return { node: { type: 'delim', mark, size: count, count, opens, closes }, end };
};

const readAt = (text: string, at: number, inLink: boolean, dead: Set<number>): Read | undefined => {
  const c = text[at] as string;
  if (c === '\n') return { node: { type: 'br' }, end: at + 1 };
  if (c === '\\') {
    const next = text[at + 1] ?? '';
    // 行末の逆斜線は改行の印。改行はそのまま描くので、印だけを外す。
    if (next === '\n') return { node: { type: 'br' }, end: at + 2 };
    return ESCAPABLE.test(next) ? { node: { type: 'text', text: next }, end: at + 2 } : undefined;
  }
  if (c === '`') return readCode(text, at, dead) ?? { node: { type: 'text', text: '`'.repeat(runLength(text, at)) }, end: at + runLength(text, at) };
  if (c === '*' || c === '_' || c === '~') return readDelim(text, at);
  if (c === '[' || (c === '!' && text[at + 1] === '[')) return readLink(text, at, inLink);
  if (inLink) return undefined;
  if (c === '<') return readAngleUrl(text, at);
  return c === 'h' || c === 'H' ? readBareUrl(text, at) : undefined;
};

/** 上に重なった印のうち、閉じなかったものを文字に戻して、下の段へまとめる。 */
const collapse = (stack: Frame[], to: number): void => {
  while (stack.length > to + 1) {
    const f = stack.pop() as Frame;
    const d = f.delim as Delim;
    const under = stack.at(-1) as Frame;
    pushText(under.children, d.mark.repeat(d.count));
    append(under.children, f.children);
    under.depth = Math.max(under.depth, f.depth);
  }
};

/** 開くとも閉じるとも読める印は、長さの和が 3 の倍数なら組にしない（CommonMark の決まり）。「**太字の*斜体*も**」の * を ** と組にしないため。 */
const pairs = (o: Delim, c: Delim): boolean => o.mark === c.mark && !((o.closes || c.opens) && (o.size + c.size) % 3 === 0 && o.size % 3 !== 0);

/** 閉じる印を、いちばん近い開く印と組にする。組にできた分だけ count を減らす。1 組の長い印からも何段もできるので、段の数で止める。 */
const closeDelim = (stack: Frame[], d: Delim): void => {
  while (d.closes && d.count > 0) {
    const at = stack.findLastIndex((f) => f.delim && pairs(f.delim, d));
    if (at < 0) return;
    collapse(stack, at);
    const frame = stack.at(-1) as Frame;
    if (frame.depth >= MAX_NEST) return;
    const opener = frame.delim as Delim;
    const use = Math.min(2, d.count, opener.count);
    const node: Inline = { type: d.mark === '~' ? 'del' : use === 2 ? 'strong' : 'em', children: frame.children };
    d.count -= use;
    opener.count -= use;
    if (opener.count > 0) {
      frame.children = [node];
      frame.depth++;
    } else {
      stack.pop();
      const under = stack.at(-1) as Frame;
      under.children.push(node);
      under.depth = Math.max(under.depth, frame.depth + 1);
    }
  }
};

const parse = (text: string, inLink: boolean): Inline[] => {
  const stack: Frame[] = [{ children: [], depth: 0 }];
  const dead = new Set<number>();
  let plain = 0;
  const flush = (to: number): void => pushText((stack.at(-1) as Frame).children, text.slice(plain, to));
  for (let i = 0; i < text.length; ) {
    const read = readAt(text, i, inLink, dead);
    if (!read) {
      i++;
      continue;
    }
    flush(i);
    i = plain = read.end;
    const node = read.node;
    if (node.type !== 'delim') {
      append((stack.at(-1) as Frame).children, [node]);
      continue;
    }
    closeDelim(stack, node);
    if (node.count > 0 && node.opens && stack.length <= MAX_NEST) stack.push({ delim: node, children: [], depth: 0 });
    else pushText((stack.at(-1) as Frame).children, node.mark.repeat(node.count));
  }
  flush(text.length);
  collapse(stack, 0);
  return (stack[0] as Frame).children;
};

/** 行内の Markdown を読む。 */
export const parseInline = (text: string): Inline[] => parse(text, false);

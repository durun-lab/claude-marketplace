// 会話ログ（Claude Code の JSONL）とストリームのメッセージを、同じ Item に揃える。読むだけで、claude を起動しない。
// 会話ログの形は非公開なので、読めない行は unknown の項目にして数を返す。
import { readFile } from 'node:fs/promises';
import { getSessionInfo, listSessions, type SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { Item, Part } from '@durun-os/sdk/sessions';

/** 通し番号を振る前の項目。番号は表示する枝の位置で決まるので、読む側が振る。 */
export type ItemBody = Omit<Item, 'seq'>;

type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean };
type Line = {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  content?: string;
  message?: { id?: string; role?: string; content?: string | Block[] };
};

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b: Block) => (b?.type === 'text' ? (b.text ?? '') : '')).join('');
};

/** content block を Part に写す。知らない種類は名前だけ残す。 */
export const partOf = (b: Block): Part => {
  if (b.type === 'text') return { type: 'text', text: b.text ?? '' };
  if (b.type === 'thinking') return { type: 'thinking', text: b.thinking ?? '' };
  if (b.type === 'tool_use') return { type: 'toolUse', id: b.id ?? '', name: b.name ?? '', input: b.input };
  if (b.type === 'tool_result') return { type: 'toolResult', toolUseId: b.tool_use_id ?? '', text: textOf(b.content), ...(b.is_error ? { isError: true } : {}) };
  return { type: 'unknown', label: b.type ?? '?' };
};

export const partsOf = (content: string | Block[] | undefined): Part[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []).map(partOf));

const atOf = (timestamp: string | undefined): number => (timestamp ? Date.parse(timestamp) || 0 : 0);

/** ユーザーの行の種類。ツールの結果だけの行はツール、compact の要約は境界として出す。 */
const userKind = (line: Line, parts: Part[]): ItemBody['kind'] => {
  if (line.isCompactSummary) return 'compact';
  if (line.isMeta) return 'notice';
  return parts.length > 0 && parts.every((p) => p.type === 'toolResult') ? 'tool' : 'user';
};

/** 1 行を項目にする。assistant は API のメッセージの id を項目の id にし、ブロックごとの行を後でまとめる。 */
export const itemOfLine = (line: Line): ItemBody => {
  const at = atOf(line.timestamp);
  const id = line.uuid ?? '';
  if (line.type === 'assistant') return { id: line.message?.id ?? id, kind: 'assistant', at, parts: partsOf(line.message?.content) };
  if (line.type === 'user') {
    const parts = partsOf(line.message?.content);
    return { id, kind: userKind(line, parts), at, parts, ...(userKind(line, parts) === 'user' ? { sender: { kind: 'human' as const } } : {}) };
  }
  if (line.type === 'system' && line.subtype === 'compact_boundary') return { id, kind: 'compact', at, parts: [] };
  return { id, kind: 'unknown', at, parts: line.content ? [{ type: 'text', text: line.content }] : [{ type: 'unknown', label: `${line.type ?? '?'}${line.subtype ? `/${line.subtype}` : ''}` }] };
};

const parseLines = (text: string): { lines: Line[]; unreadable: number } => {
  const lines: Line[] = [];
  let unreadable = 0;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw) as Line);
    } catch {
      unreadable++;
    }
  }
  return { lines, unreadable };
};

/** 最後の行（葉）から親をたどった 1 本。サブエージェントの行は本筋に入れない。 */
const mainChain = (lines: Line[]): Line[] => {
  const byId = new Map<string, Line>();
  for (const l of lines) if (l.uuid && !l.isSidechain) byId.set(l.uuid, l);
  const leaf = [...byId.values()].at(-1);
  const chain: Line[] = [];
  const seen = new Set<string>();
  for (let l = leaf; l?.uuid && !seen.has(l.uuid); l = l.parentUuid ? byId.get(l.parentUuid) : undefined) {
    seen.add(l.uuid);
    chain.push(l);
  }
  return chain.reverse();
};

/** 同じ API のメッセージの続く行を 1 つの項目にまとめる。 */
const mergeAssistant = (bodies: ItemBody[]): ItemBody[] =>
  bodies.reduce<ItemBody[]>((out, b) => {
    const last = out.at(-1);
    if (last && b.kind === 'assistant' && last.kind === 'assistant' && last.id === b.id) out[out.length - 1] = { ...last, parts: [...last.parts, ...b.parts] };
    else out.push(b);
    return out;
  }, []);

/**
 * 枝の上にあるが、会話としては見せない行。attachment は Claude Code が裏で足す文脈（日付、環境、指示など）、
 * system は compact の境界のほかはフックの集計などの内部の記録。知らない種類の行は unknown として残す。
 */
const hiddenLine = (l: Line): boolean => l.type === 'attachment' || (l.type === 'system' && l.subtype !== 'compact_boundary');

/** 会話ログの全文から、今の枝の項目を古い順に返す。 */
export const itemsFromTranscript = (text: string): { items: Item[]; unreadable: number } => {
  const { lines, unreadable } = parseLines(text);
  const items = mergeAssistant(mainChain(lines).filter((l) => !hiddenLine(l)).map(itemOfLine)).map((b, seq) => ({ ...b, seq }));
  return { items, unreadable };
};

const DEFAULT_PAGE = 100;

export type HistoryRead = { items: Item[]; hasMore: boolean; unreadable: number };

/** 会話ログから 1 ページを読む。before は seq で、省くと末尾のページ。ファイルが無ければ空。 */
export const readHistory = async (path: string | undefined, opts: { before?: number; limit?: number } = {}): Promise<HistoryRead> => {
  if (!path) return { items: [], hasMore: false, unreadable: 0 };
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return { items: [], hasMore: false, unreadable: 0 };
  }
  const { items, unreadable } = itemsFromTranscript(text);
  const before = opts.before;
  const cut = before === undefined ? -1 : items.findIndex((i) => i.seq >= before);
  const end = cut < 0 ? items.length : cut;
  const start = Math.max(0, end - (opts.limit ?? DEFAULT_PAGE));
  return { items: items.slice(start, end), hasMore: start > 0, unreadable };
};

/** 題名と抜粋。SDK は頭と尾だけを読み、git も claude も起動しない（dir を付けない）。 */
export const sessionInfo = (claudeSessionId: string): Promise<SDKSessionInfo | undefined> => getSessionInfo(claudeSessionId);

/** Claude Code の会話の一覧。dir を付けると git を起動するので付けない。 */
export const listClaudeSessions = (limit?: number): Promise<SDKSessionInfo[]> => listSessions(limit === undefined ? {} : { limit });

// 会話ログの 1 行の形と、行から Item への変換。会話ログの形は非公開なので、読めない行は unknown の項目にする。
import type { Item, Part } from '@durun-os/sdk/sessions';

/** 通し番号を振る前の項目。番号は表示する枝の位置で決まるので、読む側が振る。 */
export type ItemBody = Omit<Item, 'seq'>;

export type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean; title?: string | null; source?: { media_type?: string } };
export type Line = {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string | null;
  leafUuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  content?: string;
  message?: { id?: string; role?: string; content?: string | Block[] };
};

/** 索引に持つ行の種類。hidden は枝の上にあるが会話としては見せない行。 */
export type RowKind = 'user' | 'tool' | 'meta' | 'summary' | 'boundary' | 'assistant' | 'other' | 'hidden';

export const textOf = (content: unknown): string => {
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
  if (b.type === 'image' || b.type === 'document') return { type: 'attachment', mediaType: b.source?.media_type ?? b.type, ...(b.title ? { name: b.title } : {}) };
  return { type: 'unknown', label: b.type ?? '?' };
};

export const partsOf = (content: string | Block[] | undefined): Part[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []).map(partOf));

export const atOf = (timestamp: string | undefined): number => (timestamp ? Date.parse(timestamp) || 0 : 0);

/**
 * 行の種類。attachment は Claude Code が裏で足す文脈（日付、環境、指示など）、system は compact の境界のほかは
 * フックの集計などの内部の記録なので hidden にする。知らない種類は other として残す。
 */
export const classify = (l: Line): RowKind => {
  if (l.type === 'attachment') return 'hidden';
  if (l.type === 'system') return l.subtype === 'compact_boundary' ? 'boundary' : 'hidden';
  if (l.type === 'assistant') return 'assistant';
  if (l.type !== 'user') return 'other';
  if (l.isCompactSummary) return 'summary';
  if (l.isMeta) return 'meta';
  const c = l.message?.content;
  return Array.isArray(c) && c.length > 0 && c.every((b) => b?.type === 'tool_result') ? 'tool' : 'user';
};

const KIND_OF_ROW: Partial<Record<RowKind, ItemBody['kind']>> = { user: 'user', tool: 'tool', meta: 'notice', summary: 'compact' };

/** 1 行を項目にする。assistant は API のメッセージの id を項目の id にし、ブロックごとの行を後でまとめる。 */
export const itemOfLine = (line: Line): ItemBody => {
  const at = atOf(line.timestamp);
  const id = line.uuid ?? '';
  const row = classify(line);
  if (row === 'assistant') return { id: line.message?.id ?? id, kind: 'assistant', at, parts: partsOf(line.message?.content) };
  if (row === 'boundary') return { id, kind: 'compact', at, parts: [] };
  const kind = KIND_OF_ROW[row];
  if (kind) return { id, kind, at, parts: partsOf(line.message?.content), ...(kind === 'user' ? { sender: { kind: 'human' as const } } : {}) };
  return { id, kind: 'unknown', at, parts: line.content ? [{ type: 'text', text: line.content }] : [{ type: 'unknown', label: `${line.type ?? '?'}${line.subtype ? `/${line.subtype}` : ''}` }] };
};

/** 同じ API のメッセージの続く行を 1 つの項目にまとめる。 */
export const mergeAssistant = (bodies: ItemBody[]): ItemBody[] =>
  bodies.reduce<ItemBody[]>((out, b) => {
    const last = out.at(-1);
    if (last && b.kind === 'assistant' && last.kind === 'assistant' && last.id === b.id) out[out.length - 1] = { ...last, parts: [...last.parts, ...b.parts] };
    else out.push(b);
    return out;
  }, []);

/** compact の境界の直後の要約の行を、境界の項目の中身にする。 */
export const foldCompact = (bodies: ItemBody[], kinds: RowKind[]): ItemBody[] => {
  const out: ItemBody[] = [];
  bodies.forEach((b, i) => {
    const prev = out.at(-1);
    if (kinds[i] === 'summary' && prev && kinds[i - 1] === 'boundary') out[out.length - 1] = { ...prev, parts: b.parts };
    else out.push(b);
  });
  return out;
};

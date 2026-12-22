// 会話ログの末尾から、いまのコンテキストウィンドウの使用量を読む。一覧の会話の数だけ読むので、索引を作らずに末尾だけを見る。
import { open, stat } from 'node:fs/promises';
import type { ContextWindow } from '@durun-os/sdk/sessions';
import { contextWindowOf, type Used, usedOf, windowSizeOf } from '../contextWindow.ts';
import type { Line } from './lines.ts';

const FIRST_BYTES = 256 * 1024;
/** 大きなツールの結果が続いても、ここまでさかのぼって見つからなければ読めないとする。 */
const MAX_BYTES = 16 * 1024 * 1024;

export type ContextWindowOptions = { leaf?: string; disable1m?: boolean };

const parse = (raw: string): Line | undefined => {
  try {
    return JSON.parse(raw) as Line;
  } catch {
    return undefined;
  }
};

/** 葉から親をたどり、最初に当たる応答の使用量を返す。compact の境界に先に当たれば、次の応答までは使用量が無い。 */
const search = (lines: Line[], leaf: string | undefined, whole: boolean): { found: Used | undefined } | 'more' => {
  const chain = new Map<string, Line>();
  let last: string | undefined;
  let prompted: string | undefined;
  for (const l of lines) {
    if (l.type === 'last-prompt' && l.leafUuid) prompted = l.leafUuid;
    if (!l.uuid || l.isSidechain || !('parentUuid' in l)) continue;
    chain.set(l.uuid, l);
    last = l.uuid;
    prompted = undefined;
  }
  const wanted = leaf ?? prompted;
  let cur = wanted && (chain.has(wanted) || !whole) ? wanted : last;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const line = chain.get(cur);
    if (!line) return whole ? { found: undefined } : 'more';
    if (line.subtype === 'compact_boundary') return { found: undefined };
    const used = line.type === 'assistant' ? usedOf(line.message) : undefined;
    if (used) return { found: used };
    cur = line.parentUuid ?? undefined;
  }
  return last === undefined && !whole ? 'more' : { found: undefined };
};

const readUsed = async (path: string, size: number, leaf: string | undefined): Promise<Used | undefined> => {
  const file = await open(path, 'r');
  try {
    for (let want = FIRST_BYTES; ; want *= 4) {
      const len = Math.min(want, MAX_BYTES, size);
      const buf = Buffer.alloc(len);
      const { bytesRead } = await file.read(buf, 0, len, size - len);
      const rows = buf.subarray(0, bytesRead).toString('utf8').split('\n');
      const whole = len === size;
      const hit = search((whole ? rows : rows.slice(1)).flatMap((r) => parse(r) ?? []), leaf, whole);
      if (hit !== 'more') return hit.found;
      if (len >= MAX_BYTES) return undefined;
    }
  } finally {
    await file.close();
  }
};

const known = new Map<string, { key: string; used: Used | undefined }>();

/** 会話ログのいまの枝の使用量。大きさがモデルの id だけで決まらないときと、まだ応答が無いときは undefined。 */
export const readContextWindow = async (path: string | undefined, opts: ContextWindowOptions = {}): Promise<ContextWindow | undefined> => {
  if (!path) return undefined;
  try {
    const st = await stat(path);
    const key = `${st.size}:${st.mtimeMs}:${opts.leaf ?? ''}`;
    const hit = known.get(path);
    const used = hit?.key === key ? hit.used : await readUsed(path, st.size, opts.leaf);
    known.set(path, { key, used });
    return contextWindowOf(used, used && windowSizeOf(used.model, opts.disable1m));
  } catch {
    return undefined;
  }
};

// 差分のレビューの HTTP の口。読むだけで、git から毎回作り直す。
import type { DiffRange, DiffTarget } from '@durun-os/sdk/changes';
import { parseCompare, parseRange } from './changeRange.ts';
import { type Changes, UnknownFile } from './changes.ts';
import { CHANGES_PATHS } from './protocol.ts';

type Reply = { status: number; body?: unknown };

const NOT_FOUND: Reply = { status: 404, body: { error: 'not found' } };

const baseOf = (v: string | null): DiffTarget | undefined => {
  if (v === 'head' || v === 'branch') return v;
  return v && (parseRange(v) || parseCompare(v)) ? (v as DiffRange) : undefined;
};

/** 差分の道でなければ undefined。 */
export const handleChanges = async (changes: Changes, method: string, url: URL): Promise<Reply | undefined> => {
  if (method !== 'GET' || !url.pathname.startsWith(CHANGES_PATHS.prefix)) return undefined;
  const [id, sub, ...rest] = url.pathname.slice(CHANGES_PATHS.prefix.length).split('/').map(decodeURIComponent);
  if (!id || rest.length) return NOT_FOUND;
  if (sub === 'refs') {
    const list = await changes.branches(id);
    return list ? { status: 200, body: list } : NOT_FOUND;
  }
  const base = baseOf(url.searchParams.get('base'));
  if (!base) return { status: 400, body: { error: 'base には head か branch、省かないコミットの id 2 つの範囲、比べる 2 つ（A...B）のどれかを渡してください' } };
  if (sub === undefined) {
    const set = await changes.list(id, base);
    return set ? { status: 200, body: set } : NOT_FOUND;
  }
  const path = url.searchParams.get('path');
  if (sub !== 'file' || !path) return NOT_FOUND;
  try {
    const diff = await changes.file(id, base, path);
    return diff ? { status: 200, body: diff } : NOT_FOUND;
  } catch (e) {
    if (e instanceof UnknownFile) return { status: 404, body: { error: e.message } };
    throw e;
  }
};

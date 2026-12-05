// 動いている Claude Code のセッション。Claude Code が CLAUDE_CONFIG_DIR/sessions に置く記録を読む。
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { LiveSession, SessionsPatch } from './protocol.ts';

type Record = { sessionId?: string; pid?: number; cwd?: string; status?: string; updatedAt?: number };

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 権限が無くて送れないのは、プロセスが居るということ。
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const ID_PREFIX = 8;

export const parseSession = (raw: unknown): (LiveSession & { pid: number; updatedAt: number }) | undefined => {
  const r = raw as Record;
  if (typeof r?.sessionId !== 'string' || typeof r.pid !== 'number' || typeof r.cwd !== 'string') return undefined;
  return { id: r.sessionId, pid: r.pid, name: `${basename(r.cwd)}（${r.sessionId.slice(0, ID_PREFIX)}）`, status: r.status === 'busy' ? 'busy' : 'idle', updatedAt: r.updatedAt ?? 0 };
};

const readAll = (claudeDir: string): NonNullable<ReturnType<typeof parseSession>>[] => {
  const dir = join(claudeDir, 'sessions');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    try {
      const s = parseSession(JSON.parse(readFileSync(join(dir, f), 'utf8')));
      return s && alive(s.pid) ? [s] : [];
    } catch {
      return [];
    }
  });
};

export const liveSessions = (claudeDir: string): LiveSession[] =>
  readAll(claudeDir)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, name, status }) => ({ id, name, status }));

/** 前回との差。変わりがなければ undefined。 */
export const diffSessions = (prev: LiveSession[], next: LiveSession[]): SessionsPatch | undefined => {
  const before = new Map(prev.map((s) => [s.id, s]));
  const upsert = next.filter((s) => {
    const p = before.get(s.id);
    return !p || p.name !== s.name || p.status !== s.status;
  });
  const ids = new Set(next.map((s) => s.id));
  const remove = prev.filter((s) => !ids.has(s.id)).map((s) => s.id);
  return upsert.length || remove.length ? { upsert, remove } : undefined;
};

export const sessionForPid =(claudeDir: string, pid: number): string | undefined => readAll(claudeDir).find((s) => s.pid === pid)?.id;

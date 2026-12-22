// アカウントごと・区分ごとの使用量。上限の知らせは 1 回に 1 区分だけを運ぶので、区分ごとに分けて覚える。
import type { DatabaseSync } from 'node:sqlite';
import type { StreamEvent } from '@durun-os/claude-link/driver';
import type { Account, UsageWindow } from '@durun-os/sdk/sessions';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account_usage (
  account TEXT NOT NULL, win TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (account, win)
);`;

type RateLimit = Extract<StreamEvent, { kind: 'rateLimit' }>;

/** 知らせを前の値に重ねる。割合の無い知らせは、同じ枠の間だけ前の割合をその時刻のまま残し、推測した値は足さない。 */
export const mergeUsage = (prev: UsageWindow | undefined, e: RateLimit, now: number): UsageWindow | undefined => {
  const sameWindow = prev !== undefined && (e.resetsAt === undefined || prev.resetsAt === e.resetsAt) && (prev.resetsAt === undefined || prev.resetsAt > now);
  const resetsAt = e.resetsAt ?? (sameWindow ? prev.resetsAt : undefined);
  const fresh = { ...(e.utilization === undefined ? {} : { utilization: e.utilization }), ...(resetsAt === undefined ? {} : { resetsAt }), seenAt: now };
  if (e.status === 'rejected') return { ...fresh, reached: true };
  if (e.utilization !== undefined) return fresh;
  if (sameWindow && prev.utilization !== undefined && !prev.reached) return prev;
  return resetsAt === undefined ? prev : fresh;
};

export const createUsageStore = (db: DatabaseSync) => {
  db.exec(SCHEMA);
  const read = (account: string, win: string): UsageWindow | undefined => {
    const r = db.prepare('SELECT value FROM account_usage WHERE account = ? AND win = ?').get(account, win);
    return r && (JSON.parse(String(r.value)) as UsageWindow);
  };
  return {
    get: (account: string): Account['usage'] => {
      const rows = db.prepare('SELECT win, value FROM account_usage WHERE account = ?').all(account);
      return rows.length ? Object.fromEntries(rows.map((r) => [String(r.win), JSON.parse(String(r.value))])) : undefined;
    },
    observe: (account: string, e: RateLimit, now: number): void => {
      if (!e.window) return;
      const next = mergeUsage(read(account, e.window), e, now);
      if (next) db.prepare('INSERT OR REPLACE INTO account_usage VALUES (?, ?, ?)').run(account, e.window, JSON.stringify(next));
    },
    clear: (account: string): void => void db.prepare('DELETE FROM account_usage WHERE account = ?').run(account),
  };
};

// アカウントの表と、会話ごとに使ったアカウントの列。durun-os はトークンを読まず、置き場所のディレクトリを作り、空のときだけ消す。
// 身元と上限は持つセッションの起動のついでに届いた値を覚え、読むために claude を起動しない。
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AccountEnv, IdentityFact, StreamEvent } from '@durun-os/claude-link/driver';
import type { Account, AccountIdentity, AccountLimit, AccountLogin, AccountsPatch, AddAccountOptions } from '@durun-os/sdk/sessions';
import { createUsageStore } from './accountUsage.ts';
import type { Bus } from './bus.ts';

export const ACCOUNTS = 'accounts';
export const DEFAULT_ACCOUNT = 'default';
const DEFAULT_ROW: Account = { id: DEFAULT_ACCOUNT, label: '既定', kind: 'default' };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, grp TEXT, identity TEXT, lim TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_accounts (
  conversation TEXT NOT NULL, account TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_logins (account TEXT PRIMARY KEY, at INTEGER NOT NULL);`;

type Raw = Record<string, string | number | null>;
type RateLimit = Extract<StreamEvent, { kind: 'rateLimit' }>;
/** 会話のアカウントが決まったきっかけ。 */
export type AssignedBy = 'start' | 'switch' | 'handover' | 'fork';
export type IdentityCheck = 'first' | 'same' | 'mismatch';

const accountOf = (r: Raw): Account => ({
  id: String(r.id),
  label: String(r.label),
  kind: String(r.kind) as Account['kind'],
  ...(r.grp === null ? {} : { group: String(r.grp) }),
  ...(r.identity === null ? {} : { identity: JSON.parse(String(r.identity)) as AccountIdentity }),
  ...(r.lim === null ? {} : { limit: JSON.parse(String(r.lim)) as AccountLimit }),
});

/** 見分けるキーはメールと組織の組。片方しか聞けていなければ、聞けた分だけで比べる。 */
export const sameIdentity = (a: Omit<AccountIdentity, 'seenAt'>, b: Omit<AccountIdentity, 'seenAt'>): boolean =>
  (a.email === undefined || b.email === undefined || a.email.toLowerCase() === b.email.toLowerCase()) && (a.organization === undefined || b.organization === undefined || a.organization === b.organization);

/** rate_limit_event を覚える形に写す。rejected だけを上限に達したとみなす。 */
export const limitOf = (e: RateLimit, now: number): AccountLimit => ({
  state: e.status === 'rejected' ? 'reached' : e.status === 'allowed_warning' ? 'warning' : 'ok',
  ...(e.utilization === undefined ? {} : { utilization: e.utilization }),
  ...(e.resetsAt === undefined ? {} : { resetsAt: e.resetsAt }),
  ...(e.rateLimitType ? { kind: e.rateLimitType } : {}),
  seenAt: now,
});

/** 上限で送信を止める理由。戻る時刻を過ぎていれば止めない（次の知らせで覚え直す）。 */
export const limitHoldReason = (limit: AccountLimit | undefined, now: number): string | undefined => {
  if (limit?.state !== 'reached') return undefined;
  if (limit.resetsAt !== undefined && limit.resetsAt <= now) return undefined;
  const at = limit.resetsAt === undefined ? '' : `（${new Date(limit.resetsAt).toLocaleString('ja-JP')} に戻ります）`;
  return `このアカウントは上限に達しています${at}`;
};

export const LOGGING_IN = 'このアカウントはログインの途中です。ログインの端末を終えると使えます';

/** 区分をまたぐか。区分の無いアカウントも 1 つの区分として扱い、取り違えを確かめる側に倒す。 */
export const crossesGroup = (from: Account, to: Account): boolean => (from.group ?? '') !== (to.group ?? '');

/** 空のディレクトリだけを消す。中身があって残したときは false。 */
const removeEmpty = (dir: string): boolean => {
  try {
    rmdirSync(dir);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
};

type Deps = { path: string; root?: string; bus?: Bus; now?: () => number; newId?: () => string };

/**
 * path に ':memory:' を渡すとファイルを作らない（テスト用）。root は profile の置き場所の親（データディレクトリの accounts）。
 * root が無ければ profile は足せない。
 */
export const createAccounts = (deps: Deps) => {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  if (deps.path !== ':memory:') mkdirSync(dirname(deps.path), { recursive: true });
  const db = new DatabaseSync(deps.path);
  db.exec(SCHEMA);
  const usage = createUsageStore(db);
  db.prepare('INSERT OR IGNORE INTO accounts VALUES (?, ?, ?, NULL, NULL, NULL, 0)').run(DEFAULT_ROW.id, DEFAULT_ROW.label, DEFAULT_ROW.kind);

  /** ログインの端末が開いているアカウントと、その端末。端末はサーバーと一緒に終わるので、表に書かない。 */
  const logins = new Map<string, string>();
  const markLogin = (id: string): void => void db.prepare('INSERT INTO account_logins VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET at = excluded.at').run(id, now());
  /** 認証情報は読まず、端末を開いた事実と、会話で聞けた身元の時刻だけから決める。 */
  const loginOf = (a: Account): AccountLogin | undefined => {
    if (a.kind !== 'profile') return undefined;
    if (logins.has(a.id)) return 'open';
    const seenAt = a.identity?.email || a.identity?.organization ? a.identity.seenAt : undefined;
    const r = db.prepare('SELECT at FROM account_logins WHERE account = ?').get(a.id) as Raw | undefined;
    if (!r) return seenAt === undefined ? 'needed' : undefined;
    return seenAt === undefined || Number(r.at) > seenAt ? 'unchecked' : undefined;
  };
  const full = (r: Raw): Account => {
    const a = accountOf(r);
    const windows = usage.get(a.id);
    const login = loginOf(a);
    return { ...a, ...(windows ? { usage: windows } : {}), ...(login ? { login } : {}) };
  };
  const get = (id: string): Account | undefined => {
    const r = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Raw | undefined;
    return r && full(r);
  };
  const list = (): Account[] => (db.prepare('SELECT * FROM accounts ORDER BY created_at, rowid').all() as Raw[]).map(full);
  const publish = (patch: AccountsPatch): void => void deps.bus?.publish(ACCOUNTS, patch);
  const changed = (id: string): void => {
    const a = get(id);
    if (a) publish({ upsert: [a], remove: [] });
  };
  deps.bus?.defineResource(ACCOUNTS, list);

  const dirOf = (id: string): string | undefined => (deps.root ? join(deps.root, id) : undefined);

  return {
    list,
    get,
    add: (opts: AddAccountOptions): Account => {
      const id = newId();
      const dir = dirOf(id);
      if (!dir) throw new Error('アカウントの置き場所がありません');
      // 中身は Claude Code が /login で書く。durun-os は空のディレクトリを作るだけ。
      mkdirSync(dir, { recursive: true });
      db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, NULL, NULL, ?)').run(id, opts.label, opts.kind, opts.group ?? null, now());
      changed(id);
      return get(id) as Account;
    },
    /** 既定は外さない（undefined）。置き場所は、認証情報が残っていれば人間が消せるように残し、left を真で返す。 */
    remove: (id: string): { left: boolean } | undefined => {
      if (id === DEFAULT_ACCOUNT || !get(id)) return undefined;
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      db.prepare('DELETE FROM account_logins WHERE account = ?').run(id);
      usage.clear(id);
      const dir = dirOf(id);
      const left = dir !== undefined && !removeEmpty(dir);
      publish({ upsert: [], remove: [id] });
      return { left };
    },
    /** 開いているログインの端末。 */
    loginTerminal: (id: string): string | undefined => logins.get(id),
    loginOpened: (id: string, terminal: string): void => {
      logins.set(id, terminal);
      markLogin(id);
      changed(id);
    },
    /** 端末が終わった。ログインの端末なら、そのアカウントを返す。 */
    loginClosed: (terminal: string): string | undefined => {
      const id = [...logins].find(([, t]) => t === terminal)?.[0];
      if (id === undefined) return undefined;
      logins.delete(id);
      markLogin(id);
      changed(id);
      return id;
    },
    /** 起動の環境に渡す分。起動できないアカウントなら理由を返し、代わりに既定で起動しない。 */
    launchEnv: (id: string): AccountEnv | { error: string } => {
      const a = get(id);
      if (!a) return { error: 'そのアカウントはもうありません' };
      if (a.kind === 'default') return { kind: 'default' };
      // 書き換えの途中の認証情報を読ませない。
      if (logins.has(a.id)) return { error: LOGGING_IN };
      if (a.kind === 'apiKey') return { error: 'API キーの保管庫はまだありません' };
      const dir = dirOf(a.id);
      return dir ? { kind: 'profile', dir } : { error: 'アカウントの置き場所がありません' };
    },
    /** 会話が今使っているアカウント。記録が無ければ既定。 */
    accountOf: (conversation: string): string => {
      const r = db.prepare('SELECT account FROM conversation_accounts WHERE conversation = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(conversation) as Raw | undefined;
      return r ? String(r.account) : DEFAULT_ACCOUNT;
    },
    assign: (conversation: string, account: string, by: AssignedBy): void => {
      db.prepare('INSERT INTO conversation_accounts VALUES (?, ?, ?, ?)').run(conversation, account, now(), by);
    },
    /** 届いた身元を照らす。初めてなら覚え、同じなら見た時刻を進め、違えば覚えずに mismatch を返す。 */
    observeIdentity: (id: string, fact: Omit<IdentityFact, 'kind'>): IdentityCheck => {
      const a = get(id);
      if (!a) return 'same';
      const seen: AccountIdentity = { ...fact, seenAt: now() };
      if (a.identity && !sameIdentity(a.identity, seen)) {
        // 別の人のログインで届いた使用量かもしれないので、覚えた分を出さない。
        usage.clear(id);
        changed(id);
        return 'mismatch';
      }
      db.prepare('UPDATE accounts SET identity = ? WHERE id = ?').run(JSON.stringify({ ...a.identity, ...seen }), id);
      changed(id);
      return a.identity ? 'same' : 'first';
    },
    /** 人間が確かめた新しい身元を覚え直す。 */
    acceptIdentity: (id: string, fact: Omit<IdentityFact, 'kind'>): void => {
      db.prepare('UPDATE accounts SET identity = ? WHERE id = ?').run(JSON.stringify({ ...fact, seenAt: now() }), id);
      usage.clear(id);
      changed(id);
    },
    observeLimit: (id: string, e: RateLimit): void => {
      db.prepare('UPDATE accounts SET lim = ? WHERE id = ?').run(JSON.stringify(limitOf(e, now())), id);
      usage.observe(id, e, now());
      changed(id);
    },
    holdReason: (id: string): string | undefined => (logins.has(id) ? LOGGING_IN : limitHoldReason(get(id)?.limit, now())),
    close: (): void => db.close(),
  };
};

export type Accounts = ReturnType<typeof createAccounts>;

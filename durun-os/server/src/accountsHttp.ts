// アカウントの表の HTTP の口。人間が画面から呼ぶ道で、MCP の命令には出さない。
import type { AccountEnv, TerminalCommand } from '@durun-os/claude-link/driver';
import type { AddAccountOptions } from '@durun-os/sdk/sessions';
import { type Accounts, DEFAULT_ACCOUNT, LOGGING_IN } from './accounts.ts';
import { ACCOUNT_PATHS } from './protocol.ts';
import type { Terminals } from './terminals.ts';

type Reply = { status: number; body?: unknown };

type Deps = {
  accounts: Accounts;
  /** そのアカウントを使っていて、別のアカウントへ替えられる会話。 */
  usersOf: (account: string) => { title: string }[];
  loginCommand: (account: AccountEnv) => TerminalCommand | undefined;
  terminals?: Terminals;
  onLoginClosed: (account: string) => void;
};

/** 端末の葉がつながるまでの大きさ。つながると葉の大きさに合わせて描き直す。 */
const LOGIN_SIZE = { cols: 120, rows: 30 };
const TITLES_SHOWN = 3;

const refused = (error: string): Reply => ({ status: 409, body: { error } });

const parseAddAccount = (body: unknown): AddAccountOptions | undefined => {
  const b = body as Partial<AddAccountOptions>;
  if (typeof b?.label !== 'string' || !b.label.trim() || b.kind !== 'profile') return undefined;
  return { label: b.label.trim(), kind: 'profile', ...(typeof b.group === 'string' && b.group.trim() ? { group: b.group.trim() } : {}) };
};

const inUse = (users: { title: string }[]): string => {
  const titles = users.slice(0, TITLES_SHOWN).map((u) => `「${u.title}」`).join('');
  return `このアカウントを使う会話が ${users.length} 件あります（${titles}${users.length > TITLES_SHOWN ? 'など' : ''}）。別のアカウントに替えるか、アーカイブすると外せます`;
};

export const createAccountRoutes = ({ accounts, usersOf, loginCommand, terminals, onLoginClosed }: Deps) => {
  terminals?.onExit((info) => {
    const account = accounts.loginClosed(info.id);
    if (account !== undefined) onLoginClosed(account);
  });

  const login = (id: string): Reply => {
    const account = accounts.get(id);
    if (!account) return { status: 404, body: { error: 'そのアカウントはありません' } };
    if (account.kind !== 'profile') return refused('既定のアカウントは、端末でいつも使う claude でログインします');
    if (!terminals) return refused('durun-os の端末がありません');
    const opened = accounts.loginTerminal(id);
    const info = opened && terminals.get(opened);
    if (info) return { status: 200, body: info };
    const env = accounts.launchEnv(id);
    if ('error' in env) return refused(env.error);
    const cmd = loginCommand(env);
    if (!cmd) return refused('PATH に claude が見つかりません');
    const next = terminals.open({ ...cmd, ...LOGIN_SIZE, title: `ログイン（${account.label}）` });
    accounts.loginOpened(id, next.id);
    return { status: 200, body: next };
  };

  /** 会話を既定へ移すと区分をまたぎうるので、移さずに断る。 */
  const remove = (id: string): Reply => {
    if (id === DEFAULT_ACCOUNT) return refused('既定のアカウントは外せません');
    if (accounts.loginTerminal(id)) return refused(LOGGING_IN);
    const users = usersOf(id);
    if (users.length) return refused(inUse(users));
    const done = accounts.remove(id);
    return done ? { status: 200, body: done } : { status: 404, body: { error: 'そのアカウントはありません' } };
  };

  /** アカウントの道でなければ undefined。 */
  const handle = async (method: string, path: string, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    if (path === ACCOUNT_PATHS.root) {
      if (method === 'GET') return { status: 200, body: accounts.list() };
      if (method !== 'POST') return undefined;
      const opts = parseAddAccount(await body());
      return opts ? { status: 200, body: accounts.add(opts) } : { status: 400, body: { error: 'label と kind: profile が要ります' } };
    }
    if (method !== 'POST' || !path.startsWith(ACCOUNT_PATHS.prefix)) return undefined;
    const [id, op] = path.slice(ACCOUNT_PATHS.prefix.length).split('/').map(decodeURIComponent);
    if (op === 'login') return login(id);
    return op === 'remove' ? remove(id) : undefined;
  };

  return { handle };
};

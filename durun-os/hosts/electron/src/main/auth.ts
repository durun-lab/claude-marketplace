// 認証の仲介のメイン側。画面からの求めを受け、許可は人間の確認（OS のダイアログ）を通して記録し、要求はサーバーの仲介へ中継する。
// 確認はメインが出すので、アプリの画面からは偽れない。
import type { AuthGrant, AuthSnapshot, BrokeredRequest, BrokeredResponse, SecretInput } from '@durun-os/sdk';
import type { AuthState } from '@durun-os/server/protocol';
import type { createSecrets } from './secrets.ts';

export type AppRef = { id: string; title: string };

type Options = {
  secrets: ReturnType<typeof createSecrets>;
  /** 人間に許すかを尋ねる。 */
  confirm: (app: AppRef, provider: string, scope: string) => Promise<boolean>;
  /** サーバーへ全量を渡す。届くまで待つ。 */
  push: (state: AuthState) => Promise<void>;
  /** サーバーの仲介へ要求を送る。 */
  relay: (body: BrokeredRequest & { app: string; provider: string; scope: string }) => Promise<BrokeredResponse>;
  /** 登録か許可が変わったときに、全部の画面へ知らせる。 */
  changed: (snapshot: AuthSnapshot) => void;
};

export const createAuth = (o: Options) => {
  const sync = async (): Promise<void> => {
    await o.push(o.secrets.state());
    o.changed(o.secrets.snapshot());
  };

  return {
    /** サーバーとつながったときに送り直す。サーバーは秘密をメモリにしか持たない。 */
    pushState: (): Promise<void> => o.push(o.secrets.state()),
    snapshot: (): AuthSnapshot => o.secrets.snapshot(),
    request: async (app: AppRef, provider: string, scope: string): Promise<boolean> => {
      if (!o.secrets.has(provider)) throw new Error(`${provider} の秘密が登録されていません`);
      const grant: AuthGrant = { app: app.id, provider, scope };
      if (o.secrets.granted(grant)) return true;
      if (!(await o.confirm(app, provider, scope))) return false;
      o.secrets.grant(grant);
      await sync();
      return true;
    },
    fetch: (app: string, provider: string, scope: string, req: BrokeredRequest): Promise<BrokeredResponse> => o.relay({ ...req, app, provider, scope }),
    setSecret: async (provider: string, input: SecretInput): Promise<void> => {
      o.secrets.set(provider, input);
      await sync();
    },
    removeSecret: async (provider: string): Promise<void> => {
      if (o.secrets.remove(provider)) await sync();
    },
    revoke: async (grant: AuthGrant): Promise<void> => {
      if (o.secrets.revoke(grant)) await sync();
    },
  };
};

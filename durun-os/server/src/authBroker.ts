// 認証の仲介。秘密はメモリにだけ置き、許可済みのアプリの要求に、登録された送り先（オリジン）の確認を通してから付けて中継する。
// 1Password の op run と同じく、秘密は使う側（アプリ・エージェント）に見せない。
import type { BrokeredRequest, BrokeredResponse } from '@durun-os/sdk';
import { type AuthFetchBody, type AuthState, type BrokerSecret, normalizeOrigin } from './protocol.ts';

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/** 仲介が決めるので、アプリからは渡させないヘッダー。 */
const DROPPED = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);

export class BrokerError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** メインから届いた本文を読む。形の合わない行は捨てる。 */
export const parseAuthState = (body: unknown): AuthState => {
  const b = body as { secrets?: unknown; grants?: unknown };
  const str = (v: unknown): v is string => typeof v === 'string' && v !== '';
  const secrets = (Array.isArray(b?.secrets) ? b.secrets : []).flatMap((r: Partial<BrokerSecret>): BrokerSecret[] => {
    const origins = (Array.isArray(r?.origins) ? r.origins : []).map(normalizeOrigin).filter((o): o is string => o !== undefined);
    const { provider, value, header, prefix } = r ?? {};
    if (!str(provider) || !str(value) || !str(header) || typeof prefix !== 'string') return [];
    return origins.length && HEADER_NAME.test(header) && !/[\r\n]/.test(prefix + value) ? [{ provider, origins, header, prefix, value }] : [];
  });
  const grants = (Array.isArray(b?.grants) ? b.grants : []).flatMap((g: { app?: unknown; provider?: unknown; scope?: unknown }) => (str(g?.app) && str(g?.provider) && str(g?.scope) ? [{ app: g.app, provider: g.provider, scope: g.scope }] : []));
  return { secrets, grants };
};

type Options = { fetch?: typeof fetch };

export const createBroker = (opts: Options = {}) => {
  const send = opts.fetch ?? fetch;
  let state: AuthState = { secrets: [], grants: [] };

  const headersFor = (req: BrokeredRequest, secret: BrokerSecret): Headers => {
    const h = new Headers();
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const name = k.toLowerCase();
      if (typeof v !== 'string' || DROPPED.has(name) || name === secret.header.toLowerCase() || !HEADER_NAME.test(k) || /[\r\n]/.test(v)) continue;
      h.set(k, v);
    }
    h.set(secret.header, `${secret.prefix}${secret.value}`);
    return h;
  };

  const readLimited = async (res: Response): Promise<string> => {
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new BrokerError(502, '答えが大きすぎます');
    return text;
  };

  return {
    /** メインの全量で置き換える。 */
    setState: (next: AuthState): void => void (state = next),
    clear: (): void => void (state = { secrets: [], grants: [] }),
    fetch: async (r: AuthFetchBody): Promise<BrokeredResponse> => {
      const secret = state.secrets.find((s) => s.provider === r.provider);
      if (!secret) throw new BrokerError(404, `${r.provider} の秘密が登録されていません`);
      if (!state.grants.some((g) => g.app === r.app && g.provider === r.provider && g.scope === r.scope)) throw new BrokerError(403, `${r.app} に ${r.provider} の ${r.scope} は許されていません`);
      const url = typeof r.url === 'string' ? URL.parse(r.url) : null;
      if (!url) throw new BrokerError(400, 'url が読めません');
      if (!secret.origins.includes(url.origin)) throw new BrokerError(403, `${url.origin} は ${r.provider} の送り先ではありません`);
      try {
        // リダイレクトは辿らない。辿ると、別のオリジンへ秘密を付けたまま送ることになる。
        const res = await send(url, { method: r.method ?? 'GET', headers: headersFor(r, secret), body: r.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
        return { status: res.status, headers: Object.fromEntries(res.headers), body: await readLimited(res) };
      } catch (e) {
        if (e instanceof BrokerError) throw e;
        throw new BrokerError(502, `送れませんでした: ${(e as Error).message}`);
      }
    },
  };
};

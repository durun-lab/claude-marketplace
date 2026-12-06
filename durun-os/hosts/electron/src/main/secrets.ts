// 秘密の保管と、アプリへの許可の記録。秘密は OS の鍵保管で暗号化してからファイルに置き（Electron の safeStorage）、画面にもエージェントにも渡さない。
// 復号した値は、サーバーの仲介へ渡すときにだけ取り出す。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthGrant, AuthSnapshot, SecretInput } from '@durun-os/sdk';
import { type AuthState, normalizeOrigin } from '@durun-os/server/protocol';
import { readJson, writeJson } from './persist.ts';

/** safeStorage と同じ形。テストでは差し替える。 */
export type Cipher = { available: () => boolean; encrypt: (plain: string) => Buffer; decrypt: (data: Buffer) => string };

type StoredSecret = { origins: string[]; header: string; prefix: string; enc: string };
type AuthDoc = { version: 1; secrets: Record<string, StoredSecret>; grants: AuthGrant[] };

const DEFAULT_HEADER = 'Authorization';
const DEFAULT_PREFIX = 'Bearer ';
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const sameGrant = (a: AuthGrant, b: AuthGrant): boolean => a.app === b.app && a.provider === b.provider && a.scope === b.scope;

const load = (file: string): AuthDoc => {
  const raw = readJson(file) as Partial<AuthDoc> | undefined;
  const secrets = raw?.secrets && typeof raw.secrets === 'object' ? raw.secrets : {};
  const grants = Array.isArray(raw?.grants) ? raw.grants.filter((g) => typeof g?.app === 'string' && typeof g.provider === 'string' && typeof g.scope === 'string') : [];
  return { version: 1, secrets, grants };
};

export const createSecrets = (dir: string, cipher: Cipher) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'auth.json');
  const doc = load(file);
  const save = (): void => writeJson(file, doc);

  const decrypt = (s: StoredSecret): string | undefined => {
    try {
      return cipher.decrypt(Buffer.from(s.enc, 'base64'));
    } catch {
      // 鍵保管が変わって読めなくなった行。登録し直してもらうので、仲介には渡さない。
      return undefined;
    }
  };

  return {
    /** 値を除いた見出しと、許可の記録。画面へ渡してよい形。 */
    snapshot: (): AuthSnapshot => ({
      secrets: Object.entries(doc.secrets).map(([provider, s]) => ({ provider, origins: s.origins, header: s.header })),
      grants: doc.grants,
    }),
    /** サーバーの仲介へ渡す全量。読めない行は含めない。 */
    state: (): AuthState => ({
      secrets: Object.entries(doc.secrets).flatMap(([provider, s]) => {
        const value = decrypt(s);
        return value === undefined ? [] : [{ provider, origins: s.origins, header: s.header, prefix: s.prefix, value }];
      }),
      grants: doc.grants,
    }),
    has: (provider: string): boolean => provider in doc.secrets,
    /** 同じ provider は上書きする。鍵保管が使えない、送り先が https のオリジンでない、値が空のときは throw する。 */
    set: (provider: string, input: SecretInput): void => {
      const origins = input.origins.map(normalizeOrigin);
      const header = input.header || DEFAULT_HEADER;
      const prefix = input.prefix ?? DEFAULT_PREFIX;
      if (!provider.trim() || !input.value) throw new Error('provider と値が要ります');
      if (!origins.length || origins.some((o) => o === undefined)) throw new Error('送り先は https://ホスト の形で書きます');
      if (!HEADER_NAME.test(header) || /[\r\n]/.test(prefix + input.value)) throw new Error('ヘッダーか値に使えない文字があります');
      if (!cipher.available()) throw new Error('OS の鍵保管が使えないので、秘密を保存できません');
      doc.secrets[provider] = { origins: [...new Set(origins as string[])], header, prefix, enc: cipher.encrypt(input.value).toString('base64') };
      save();
    },
    /** 秘密を消す。その provider への許可も一緒に消し、同じ名前で登録し直しても前の許可を引き継がない。 */
    remove: (provider: string): boolean => {
      if (!(provider in doc.secrets)) return false;
      delete doc.secrets[provider];
      doc.grants = doc.grants.filter((g) => g.provider !== provider);
      save();
      return true;
    },
    granted: (g: AuthGrant): boolean => doc.grants.some((x) => sameGrant(x, g)),
    grant: (g: AuthGrant): void => {
      if (doc.grants.some((x) => sameGrant(x, g))) return;
      doc.grants = [...doc.grants, g];
      save();
    },
    revoke: (g: AuthGrant): boolean => {
      const next = doc.grants.filter((x) => !sameGrant(x, g));
      if (next.length === doc.grants.length) return false;
      doc.grants = next;
      save();
      return true;
    },
  };
};

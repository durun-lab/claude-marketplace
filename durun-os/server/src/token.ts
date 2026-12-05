// 起動ごとのトークンを、本人だけが読めるファイルに置く（Jupyter のトークンと同じ方式）。
import crypto from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { TOKEN_FILE_NAME, TOKEN_HEADER } from './protocol.ts';

export const issueToken = (dir: string): ((req: IncomingMessage) => boolean) => {
  const token = crypto.randomBytes(32).toString('base64url');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, TOKEN_FILE_NAME), token, { mode: 0o600 });
  const expected = Buffer.from(token);
  return (req) => {
    const given = req.headers[TOKEN_HEADER];
    if (typeof given !== 'string') return false;
    const b = Buffer.from(given);
    return b.length === expected.length && crypto.timingSafeEqual(b, expected);
  };
};

// 起動ごとのトークンを、本人だけが読めるファイルに置く（Jupyter のトークンと同じ方式）。
import crypto from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { CONVERSATION_TOKEN_HEADER, TOKEN_FILE_NAME, TOKEN_HEADER } from './protocol.ts';

const TOKEN_BYTES = 32;
const newToken = (): string => crypto.randomBytes(TOKEN_BYTES).toString('base64url');

/** ヘッダーの値がトークンと同じか。かかる時間から中身を推し量れないよう、定数時間で比べる。 */
const matches = (token: string, given: string | string[] | undefined): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(token);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const issueToken = (dir: string): ((req: IncomingMessage) => boolean) => {
  const token = newToken();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, TOKEN_FILE_NAME), token, { mode: 0o600 });
  return (req) => matches(token, req.headers[TOKEN_HEADER]);
};

/**
 * MCP の URL に入れた会話の id が、その会話のプロセスのものかを確かめるトークン。id は context list で誰でも読めるので、id だけでは呼び手を決めない。
 * メモリにだけ持ち、表にもログにも書かない。サーバーを起こし直すと、次の起動で新しいトークンを渡す。
 */
export const createConversationTokens = () => {
  const tokens = new Map<string, string>();
  /** プロセスを起動するたびに替える。前のプロセスのトークンは効かなくなる。 */
  const issue = (conversation: string): string => {
    const token = newToken();
    tokens.set(conversation, token);
    return token;
  };
  return {
    issue,
    /** 会話の代わりに命令を呼ぶ道具に渡す分。動いているプロセスを締め出さないよう、あれば今のものを返す。 */
    current: (conversation: string): string => tokens.get(conversation) ?? issue(conversation),
    accepts: (conversation: string, headers: IncomingHttpHeaders): boolean => {
      const token = tokens.get(conversation);
      return token !== undefined && matches(token, headers[CONVERSATION_TOKEN_HEADER]);
    },
  };
};

export type ConversationTokens = ReturnType<typeof createConversationTokens>;

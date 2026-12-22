// コンテキストの HTTP の口。読む道と、人間の操作の道。中身を足すのは会話の MCP の命令（contextCommands.ts）。
import type { Contexts } from './contexts.ts';
import { CONTEXT_OPS, CONTEXT_PATHS, type ContextOp } from './protocol.ts';

type Reply = { status: number; body?: unknown };

const NOT_FOUND: Reply = { status: 404, body: { error: 'not found' } };

const STATE_OF: Record<ContextOp, 'open' | 'closed'> = { close: 'closed', reopen: 'open' };

const found = (body: unknown): Reply => (body ? { status: 200, body } : NOT_FOUND);

const handleUpdate = (contexts: Contexts, id: string, args: unknown): Reply => {
  try {
    return found(contexts.update(id, (args ?? {}) as Record<string, unknown>));
  } catch (e) {
    return { status: 400, body: { error: (e as Error).message } };
  }
};

const handleDoc = (contexts: Contexts, id: string, ref: string, args: unknown): Reply => {
  try {
    return { status: 200, body: contexts.updateDoc(id, ref, (args ?? {}) as Record<string, unknown>) };
  } catch (e) {
    return { status: 400, body: { error: (e as Error).message } };
  }
};

const handleOp = (contexts: Contexts, path: string, body: () => Promise<unknown>): Reply | Promise<Reply> | undefined => {
  if (!path.startsWith(CONTEXT_PATHS.prefix)) return undefined;
  const [id, op, ...rest] = path.slice(CONTEXT_PATHS.prefix.length).split('/').map(decodeURIComponent);
  if (id && op === 'update' && !rest.length) return body().then((args) => handleUpdate(contexts, id, args));
  const [ref, sub] = rest;
  if (id && op === 'docs' && ref && sub === 'update' && rest.length === 2) return body().then((args) => handleDoc(contexts, id, ref, args));
  const known = CONTEXT_OPS.find((o) => o === op);
  if (!id || !known || rest.length) return NOT_FOUND;
  return found(contexts.setState(id, STATE_OF[known]));
};

/** コンテキストの道でなければ undefined。待つのは本文を読むときだけにして、ほかの道の処理を遅らせない。 */
export const handleContexts = (contexts: Contexts, method: string, path: string, body: () => Promise<unknown>): Reply | Promise<Reply> | undefined => {
  if (method === 'POST') return handleOp(contexts, path, body);
  if (method !== 'GET') return undefined;
  if (path === CONTEXT_PATHS.root) return { status: 200, body: contexts.list() };
  if (!path.startsWith(CONTEXT_PATHS.prefix)) return undefined;
  const [id, sub, ref, ...rest] = path.slice(CONTEXT_PATHS.prefix.length).split('/').map(decodeURIComponent);
  if (!id || rest.length) return NOT_FOUND;
  if (sub === undefined) {
    const c = contexts.read(id);
    return c ? { status: 200, body: c } : NOT_FOUND;
  }
  if (sub !== 'docs' || !ref) return NOT_FOUND;
  const d = contexts.doc(id, ref);
  return d ? { status: 200, body: d } : NOT_FOUND;
};

// コンテキストの HTTP の口。読む道と、閉じる・開き直すの道。中身を足すのは会話の MCP の命令（contextCommands.ts）。
import type { Contexts } from './contexts.ts';
import { CONTEXT_OPS, CONTEXT_PATHS, type ContextOp } from './protocol.ts';

type Reply = { status: number; body?: unknown };

const NOT_FOUND: Reply = { status: 404, body: { error: 'not found' } };

const STATE_OF: Record<ContextOp, 'open' | 'closed'> = { close: 'closed', reopen: 'open' };

const handleOp = (contexts: Contexts, path: string): Reply | undefined => {
  if (!path.startsWith(CONTEXT_PATHS.prefix)) return undefined;
  const [id, op, ...rest] = path.slice(CONTEXT_PATHS.prefix.length).split('/').map(decodeURIComponent);
  const known = CONTEXT_OPS.find((o) => o === op);
  if (!id || !known || rest.length) return NOT_FOUND;
  const summary = contexts.setState(id, STATE_OF[known]);
  return summary ? { status: 200, body: summary } : NOT_FOUND;
};

/** コンテキストの道でなければ undefined。 */
export const handleContexts = (contexts: Contexts, method: string, path: string): Reply | undefined => {
  if (method === 'POST') return handleOp(contexts, path);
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

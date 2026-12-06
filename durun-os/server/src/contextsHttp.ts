// コンテキストの HTTP の口。読むだけで、書くのは会話の MCP の命令（contextCommands.ts）。
import type { Contexts } from './contexts.ts';
import { CONTEXT_PATHS } from './protocol.ts';

type Reply = { status: number; body?: unknown };

const NOT_FOUND: Reply = { status: 404, body: { error: 'not found' } };

/** コンテキストの道でなければ undefined。 */
export const handleContexts = (contexts: Contexts, method: string, path: string): Reply | undefined => {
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

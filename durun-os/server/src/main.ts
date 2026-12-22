// durun-os のサーバー。資源の持ち主として、MCP の入口とホストとの道を持つ。
import { watch } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { createDriver } from '@durun-os/claude-link/driver';
import { currentPlatform, dirKey, sessionRecordsDir } from '@durun-os/claude-link/platform';
import { configureTranscriptIndex } from '@durun-os/claude-link/transcript';
import { BrokerError, createBroker, parseAuthState } from './authBroker.ts';
import { createBus } from './bus.ts';
import { emitFromBody, parseDeclarations, parseSince, resourceName, setAwake, streamBus, watchSessions } from './busHttp.ts';
import { CLAUDE_DIR, DATA_DIR, PORT } from './config.ts';
import { bodyLimitOf, createConversations, replyJson } from './conversationsHttp.ts';
import { conversationInPath, createMcp, mcpLaunch } from './mcp.ts';
import { osWindowCommands } from './osCommands.ts';
import { appCommands, hostApps, OS_COMMANDS, setAppCommands } from './appCommands.ts';
import type { Caller } from './commands.ts';
import { contextCommands } from './contextCommands.ts';
import { contextConversationCommands } from './contextConversations.ts';
import { DEFAULT_LIMITS, parseContextLimits } from './contextLimits.ts';
import { contextHandoverCommand } from './contextHandover.ts';
import { answerCall, callHost, onHostClosed, streamHost } from './hostLink.ts';
import { createOscReceiver, parseOscListen } from './osc.ts';
import { createOscSender, parseOscStates } from './oscOut.ts';
import { BROWSER_COMMANDS, setLeases } from './panes.ts';
import { AUTH_PATHS, type AuthFetchBody, BUS_PATHS, PATHS } from './protocol.ts';
import { spawnPty } from './pty.ts';
import { reviewCommands } from './reviewCommands.ts';
import { liveSessions, sessionForPid } from './sessions.ts';
import { createTerminals } from './terminals.ts';
import { createConversationTokens, issueToken } from './token.ts';

const MAX_BODY_BYTES = 1024 * 1024;
const LOCAL_HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const hasToken = issueToken(DATA_DIR);
const bus = createBus();
const broker = createBroker();
// 秘密はメインから受けてメモリにだけ置く。ホストが切れたら捨て、つなぎ直しのときにメインが送り直す。
onHostClosed(() => broker.clear());
watchSessions(bus, () => liveSessions(CLAUDE_DIR));
// 索引をデータ置き場に置き、サーバーを起こし直しても会話ログを頭から読み直さない。
configureTranscriptIndex({ dir: join(DATA_DIR, 'transcript-index') });
const RECORDS_SETTLE_MS = 300;

/** セッション記録のディレクトリの変化を見張る。書き換えは続けて届くので、静まってから 1 回だけ呼ぶ。 */
const watchRecords = (onChange: () => void): (() => void) => {
  let timer: NodeJS.Timeout | undefined;
  try {
    const w = watch(sessionRecordsDir(currentPlatform()), () => {
      clearTimeout(timer);
      timer = setTimeout(onChange, RECORDS_SETTLE_MS);
    });
    w.on('error', () => w.close());
    return () => (clearTimeout(timer), w.close());
  } catch {
    // claude を 1 度も起動していなければディレクトリが無い。一覧を読むたびの読み直しだけにする。
    return () => undefined;
  }
};

const terminals = createTerminals({ bus, spawn: spawnPty });
const conversationTokens = createConversationTokens();
const conversations = createConversations({ dataDir: DATA_DIR, bus, driver: createDriver(), platform: currentPlatform(), watchRecords, terminals, mcp: mcpLaunch(PORT, conversationTokens) });
const contextLook = { contexts: conversations.contexts, titleOf: conversations.titleOf, conversationOf: conversations.conversationOf, dirKey: (dir: string) => dirKey(currentPlatform(), dir) };
// 上限は設定の項目で、ホストが値を知らせる。
let contextLimits = DEFAULT_LIMITS;
const contextCmds = [...contextCommands({ ...contextLook, open: (call) => callHost({ type: 'open', ...call }), history: conversations.historyPage }), ...contextConversationCommands({ ...contextLook, control: conversations.control, limits: () => contextLimits }), contextHandoverCommand({ contexts: conversations.contexts, request: conversations.requestHandover })];
const osCmds = [...OS_COMMANDS, ...osWindowCommands({ contexts: conversations.contexts, call: callHost, apps: hostApps })];
const reviewCmds = reviewCommands({ reviews: conversations.reviews, changes: conversations.changes });
const mcp = createMcp(() => [...osCmds, ...contextCmds, ...reviewCmds, ...BROWSER_COMMANDS, ...appCommands()]);
// 持つセッションと端末の子プロセスを残さないための後始末。シグナル無しで止まったときは、次の送信の resume で続ける。
process.on('exit', () => (terminals.closeAll(), conversations.close()));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0));

/** 127.0.0.1 でだけ listen するが、DNS リバインディングとほかのサイトからの書き込みを防ぐため、Host と Origin も確かめる。 */
const allowed = (req: IncomingMessage): boolean => {
  const host = req.headers.host?.toLowerCase() ?? '';
  const origin = req.headers.origin;
  return LOCAL_HOSTS.includes(host) && (origin === undefined || URL.parse(origin)?.host === host);
};

const readBody = async (req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'body too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
};

const json = (res: ServerResponse, value: unknown, status = 200): void => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
};

/**
 * MCP の呼び手。durun-os が起動した会話は URL に入れた会話の id で決め、その会話のプロセスに渡したトークンが無ければ断る。
 * URL に会話の id が無ければ、headersHelper が付けた claude の PID をセッションの記録と照らす（ペインの貸し先だけに使う）。
 */
const callerOf = (req: IncomingMessage, conversation: string): Caller | undefined => {
  if (conversation) {
    if (!conversationTokens.accepts(conversation, req.headers)) throw new HttpError(401, 'unauthorized');
    return conversations.callerOf(conversation);
  }
  const pid = Number(req.headers['x-claude-pid']);
  const sessionId = Number.isInteger(pid) && pid > 0 ? sessionForPid(CLAUDE_DIR, pid) : undefined;
  return sessionId ? { sessionId } : undefined;
};

// OSC のポートは設定の項目で、ホストが値を知らせる。サーバーを起こし直したら、つなぎ直したホストが送り直す。
const osc = createOscReceiver({ onInput: (address, value) => bus.input(address, value), onError: (e) => process.stderr.write(`OSC を受けられません: ${e.message}\n`) });
const oscOut = createOscSender({ ownPort: osc.port, onError: (e) => process.stderr.write(`OSC を送れません: ${e.message}\n`) });
process.on('exit', () => (osc.close(), oscOut.close()));

const hostRoute = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
  if (!hasToken(req)) throw new HttpError(401, 'unauthorized');
  if (req.method === 'GET' && path === PATHS.events) return streamHost(res);
  if (req.method === 'GET' && path === BUS_PATHS.stream) return streamBus(bus, req, res, parseSince(new URL(req.url ?? '/', 'http://localhost').searchParams.get('since')));
  if (req.method === 'GET' && path.startsWith(BUS_PATHS.resource)) {
    await conversations.prepareResource(resourceName(path));
    const snap = bus.snapshot(resourceName(path));
    return snap ? json(res, snap) : json(res, { error: 'not found' }, 404);
  }
  if (req.method === 'GET' && path === PATHS.sessions) return json(res, liveSessions(CLAUDE_DIR));
  const url = new URL(req.url ?? '/', 'http://localhost');
  const conv = await conversations.handle(req.method ?? 'GET', url, () => readBody(req, bodyLimitOf(url.pathname)));
  if (conv) return replyJson(res, conv);
  if (req.method !== 'POST') throw new HttpError(404, 'not found');
  const body = await readBody(req);
  if (path === BUS_PATHS.apps) return void (bus.declare(parseDeclarations(body)), res.writeHead(204).end());
  if (path === BUS_PATHS.awake) return void (setAwake(bus, body), res.writeHead(204).end());
  if (path === BUS_PATHS.emit) {
    const r = emitFromBody(bus, body);
    return r.error ? json(res, { error: r.error }, r.status) : void res.writeHead(r.status).end();
  }
  if (path === AUTH_PATHS.state) return void (broker.setState(parseAuthState(body)), res.writeHead(204).end());
  if (path === AUTH_PATHS.fetch) {
    try {
      return json(res, await broker.fetch(body as AuthFetchBody));
    } catch (e) {
      if (e instanceof BrokerError) return json(res, { error: e.message }, e.status);
      throw e;
    }
  }
  if (path === PATHS.leases) return void (setLeases(body), res.writeHead(204).end());
  if (path === PATHS.osc) {
    const { port, scope } = parseOscListen(body);
    return void (osc.listen(port, scope), res.writeHead(204).end());
  }
  if (path === PATHS.contextLimits) return void ((contextLimits = parseContextLimits(body, contextLimits)), res.writeHead(204).end());
  if (path === PATHS.mcpToken) {
    const id = (body as { conversation?: unknown }).conversation;
    if (typeof id !== 'string' || !conversations.callerOf(id)) throw new HttpError(404, 'not found');
    return json(res, { token: conversationTokens.current(id) });
  }
  if (path === PATHS.oscStates) return void (oscOut.set(parseOscStates(body)), res.writeHead(204).end());
  if (path === PATHS.commands) return void (setAppCommands(body), res.writeHead(204).end());
  if (path.startsWith(PATHS.reply)) return void res.writeHead(answerCall(path.slice(PATHS.reply.length), body) ? 204 : 404).end();
  throw new HttpError(404, 'not found');
};

const route = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const conversation = conversationInPath(path);
  if (conversation !== undefined) {
    if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    const caller = callerOf(req, conversation);
    return mcp(res, await readBody(req), caller);
  }
  if (path.startsWith('/api/host/')) return hostRoute(req, res, path);
  throw new HttpError(404, 'not found');
};

const server = http.createServer((req, res) => {
  if (!allowed(req)) return void res.writeHead(403).end('forbidden');
  route(req, res).catch((e: unknown) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, { error: (e as Error).message }, status);
    else res.end();
  });
});

server.on('error', (e: NodeJS.ErrnoException) => {
  process.stderr.write(e.code === 'EADDRINUSE' ? `ポート ${PORT} は使用中です。DURUN_OS_PORT で変更できます。\n` : `${e.message}\n`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => process.stdout.write(`durun-os server: http://127.0.0.1:${PORT}\n`));

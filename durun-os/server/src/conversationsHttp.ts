// 会話の HTTP の口と、読む経路・書く経路の組み立て。一覧と履歴の差分はバスの資源で流す。
import { statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Driver } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { PageOptions, PendingAnswer, SendMessage, StartOptions } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import { createHooks, type Hooks } from './hooks.ts';
import { createConversationStore } from './conversationStore.ts';
import { createConversationOps } from './conversationOps.ts';
import { createConversationsControl, NoPending, NotFound, NotRunning, Refused } from './conversationsControl.ts';
import { createConversationList, createHistory, historyIdOf } from './conversationsRead.ts';
import { deliveriesIdOf } from './deliveryQueue.ts';
import { CONVERSATION_PATHS } from './protocol.ts';

type Reply = { status: number; body?: unknown };

/** 利用者の情報のキーは「アプリの id.名前」。 */
const LABEL_KEY = /^[^.\s]+\.\S+$/;

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const parseStart = (body: unknown): StartOptions | undefined => {
  const b = body as Partial<StartOptions>;
  if (typeof b?.cwd !== 'string' || !isDir(b.cwd)) return undefined;
  return { cwd: b.cwd, ...(typeof b.prompt === 'string' ? { prompt: b.prompt } : {}), ...(typeof b.model === 'string' && b.model ? { model: b.model } : {}), ...(typeof b.permissionMode === 'string' && b.permissionMode ? { permissionMode: b.permissionMode } : {}) };
};

const parseSend = (body: unknown): SendMessage | undefined => {
  const b = body as Partial<SendMessage>;
  return typeof b?.clientId === 'string' && b.clientId && typeof b.text === 'string' && b.text.trim() ? { clientId: b.clientId, text: b.text } : undefined;
};

const isAnswer = (a: unknown): a is PendingAnswer => {
  const b = a as Partial<{ kind: string; allow: unknown; answers: unknown }> | undefined;
  if (b?.kind === 'permission') return typeof b.allow === 'boolean';
  return b?.kind === 'question' && typeof b.answers === 'object' && b.answers !== null;
};

const parsePage = (q: URLSearchParams): PageOptions => {
  const n = (k: string): number | undefined => (q.has(k) && Number.isInteger(Number(q.get(k))) ? Number(q.get(k)) : undefined);
  const before = n('before');
  const limit = n('limit');
  return { ...(before === undefined ? {} : { before }), ...(limit === undefined ? {} : { limit }) };
};

/** dataDir に ':memory:' を渡すと、表をファイルに書かない（テスト用）。 */
export const createConversations = (opts: { dataDir: string; bus: Bus; driver: Driver; platform: PlatformEnv; titleOf?: (claudeSessionId: string) => Promise<string | undefined>; holdReason?: (id: string) => string | undefined; hooks?: Hooks }) => {
  const hooks = opts.hooks ?? createHooks();
  const store = createConversationStore(opts.dataDir === ':memory:' ? ':memory:' : join(opts.dataDir, 'conversations.db'));
  const history = createHistory({ store, bus: opts.bus, platform: opts.platform });
  const control = createConversationsControl({ store, bus: opts.bus, driver: opts.driver, history, platform: opts.platform, hooks, ...(opts.titleOf ? { titleOf: opts.titleOf } : {}), ...(opts.holdReason ? { holdReason: opts.holdReason } : {}) });
  const list = createConversationList({ store, bus: opts.bus, platform: opts.platform, liveOf: control.liveOf });
  control.bindList(list);
  const ops = createConversationOps({ store, platform: opts.platform, driver: opts.driver, history, control });
  // 起動のたびに、途中だった送信を会話ログと突き合わせる。
  const reconciled = control.reconcile().catch(() => undefined);

  /** method と path と本文から答えを作る。会話の道でなければ undefined。 */
  const handle = async (method: string, url: URL, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    const path = url.pathname;
    if (path === CONVERSATION_PATHS.root) {
      if (method === 'GET') return { status: 200, body: list.list() };
      if (method !== 'POST') return undefined;
      const start = parseStart(await body());
      return start ? { status: 200, body: control.start(start) } : { status: 400, body: { error: 'cwd に、あるディレクトリを渡してください' } };
    }
    if (!path.startsWith(CONVERSATION_PATHS.prefix)) return undefined;
    const [id, op] = path.slice(CONVERSATION_PATHS.prefix.length).split('/').map(decodeURIComponent);
    try {
      if (method === 'GET' && op === 'history') {
        const page = await history.page(id, parsePage(url.searchParams));
        return page ? { status: 200, body: page } : { status: 404, body: { error: 'not found' } };
      }
      if (method === 'POST' && op === 'answer') {
        const b = (await body()) as { pendingId?: unknown; answer?: PendingAnswer };
        if (typeof b?.pendingId !== 'string' || !isAnswer(b.answer)) return { status: 400, body: { error: 'pendingId と answer が要ります' } };
        control.answer(id, b.pendingId, b.answer);
        return { status: 200 };
      }
      if (method === 'POST' && op === 'interrupt') {
        await control.interrupt(id);
        return { status: 200 };
      }
      if (method !== 'POST') return undefined;
      if (op === 'send') {
        const msg = parseSend(await body());
        return msg ? { status: 200, body: control.send(id, msg) } : { status: 400, body: { error: 'clientId と text が要ります' } };
      }
      return await operate(id, op, body);
    } catch (e) {
      if (e instanceof NotFound) return { status: 404, body: { error: 'not found' } };
      if (e instanceof NotRunning) return { status: 409, body: { error: '動いていません' } };
      if (e instanceof NoPending) return { status: 409, body: { error: '答えを待っているものがありません' } };
      if (e instanceof Refused) return { status: 409, body: { error: e.message } };
      throw e;
    }
  };

  /** 送信と答えのほかの操作。本文の形が違えば 400、今できなければ 409 で理由を返す。 */
  const operate = async (id: string, op: string | undefined, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    const b = ((await body()) ?? {}) as Record<string, unknown>;
    const str = (k: string): string | undefined => (typeof b[k] === 'string' && b[k] ? (b[k] as string) : undefined);
    if (op === 'command') {
      const name = str('name');
      return name ? { status: 200, body: control.command(id, name, str('args')) } : { status: 400, body: { error: 'name が要ります' } };
    }
    const simple: Record<string, () => void> = {
      compact: () => ops.compact(id, str('instructions')),
      clear: () => ops.clear(id),
      resume: () => control.resume(id),
      stop: () => control.stop(id),
    };
    if (op && simple[op]) {
      simple[op]();
      return { status: 200 };
    }
    if (op === 'fork') {
      const at = str('at');
      return { status: 200, body: await ops.fork(id, at ? { at } : {}) };
    }
    if (op === 'rewind') {
      const to = str('to');
      if (!to || typeof b.files !== 'boolean' || (b.as !== 'inPlace' && b.as !== 'fork')) return { status: 400, body: { error: 'to と files と as（inPlace か fork）が要ります' } };
      return { status: 200, body: await ops.rewind(id, { to, files: b.files, as: b.as }) };
    }
    if (op === 'label') {
      const key = str('key');
      if (!key || !LABEL_KEY.test(key) || (b.value !== undefined && typeof b.value !== 'string')) return { status: 400, body: { error: 'key は「アプリの id.名前」、value は文字列か省略にしてください' } };
      ops.label(id, key, b.value as string | undefined);
      return { status: 200 };
    }
    return undefined;
  };

  return {
    handle,
    /** 確認待ちのある会話か。 */
    isAwaitingAnswer: control.isAwaitingAnswer,
    /** 止めていた送信を流し直す。確認が済むと自動で呼ばれる。 */
    releaseHeld: control.flush,
    /** 起こし直しの突き合わせが終わるまで待つ（テスト用）。 */
    reconciled,
    /** アプリが起きたフックを受ける口（SessionsHost.hooks）。 */
    hooks,
    /** 資源 conversation/<id> を読む前に、その会話を開いて資源に登録する。 */
    prepareResource: async (resource: string): Promise<void> => {
      const id = historyIdOf(resource);
      if (id) await history.open(id);
      const deliveriesId = deliveriesIdOf(resource);
      if (deliveriesId) control.ensureDeliveries(deliveriesId);
    },
    close: (): void => {
      control.closeAll();
      store.close();
    },
  };
};

export const replyJson = (res: ServerResponse, r: Reply): void => {
  if (r.body === undefined) return void res.writeHead(r.status).end();
  res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
};

export type ConversationsService = ReturnType<typeof createConversations>;

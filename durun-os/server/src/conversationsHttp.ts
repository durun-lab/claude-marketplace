// 会話の HTTP の口と、読む経路・書く経路の組み立て。一覧と履歴の差分はバスの資源で流す。
import { statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { type Driver, isAttachable, type LaunchOptions, type TerminalCommand, type TerminalLaunchOptions } from '@durun-os/claude-link/driver';
import { dirKey, isPidAlive, type PlatformEnv } from '@durun-os/claude-link/platform';
import type { AddAccountOptions, Attachment, PageOptions, PendingAnswer, PtyInfo, SeenIdentity, SendMessage, StartOptions } from '@durun-os/sdk/sessions';
import { type Accounts, createAccounts } from './accounts.ts';
import type { Bus } from './bus.ts';
import type { Caller } from './commands.ts';
import { createChanges } from './changes.ts';
import { handleChanges } from './changesHttp.ts';
import { createContextHandover } from './contextHandover.ts';
import { createContexts, docFilesIn, memoryDocFiles } from './contexts.ts';
import { handleContexts } from './contextsHttp.ts';
import { createContextStore } from './contextStore.ts';
import { createHooks, type Hooks } from './hooks.ts';
import { createConversationStore, openDatabase } from './conversationStore.ts';
import { createConversationOps } from './conversationOps.ts';
import { createConversationPlaces } from './conversationPlaces.ts';
import { BadAccount, createConversationsControl, defaultHandover, type Handover, NoPending, NotFound, NotRunning, Refused } from './conversationsControl.ts';
import { createObserved, type ObservedSources } from './conversationsObserved.ts';
import { CONVERSATIONS, createConversationList, createHistory, historyIdOf, isReleased } from './conversationsRead.ts';
import { deliveriesIdOf } from './deliveryQueue.ts';
import { ACCOUNT_PATHS, CONVERSATION_PATHS, PTY_PATHS } from './protocol.ts';
import { createPtyRoutes, sizeOf } from './ptyHttp.ts';
import { createReviews } from './reviews.ts';
import { handleReviews } from './reviewsHttp.ts';
import type { Terminals } from './terminals.ts';

type Reply = { status: number; body?: unknown };

/** 利用者の情報のキーは「アプリの id.名前」。 */
const LABEL_KEY = /^[^.\s]+\.\S+$/;

export const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const parseStart = (body: unknown): StartOptions | undefined => {
  const b = body as Partial<StartOptions>;
  if (typeof b?.cwd !== 'string' || !isDir(b.cwd)) return undefined;
  const str = (v: unknown): v is string => typeof v === 'string' && v !== '';
  return {
    cwd: b.cwd,
    ...(typeof b.prompt === 'string' ? { prompt: b.prompt } : {}),
    ...(str(b.model) ? { model: b.model } : {}),
    ...(str(b.permissionMode) ? { permissionMode: b.permissionMode } : {}),
    ...(str(b.account) ? { account: b.account } : {}),
  };
};

const parseAddAccount = (body: unknown): AddAccountOptions | undefined => {
  const b = body as Partial<AddAccountOptions>;
  if (typeof b?.label !== 'string' || !b.label.trim() || b.kind !== 'profile') return undefined;
  return { label: b.label.trim(), kind: 'profile', ...(typeof b.group === 'string' && b.group.trim() ? { group: b.group.trim() } : {}) };
};

/** アカウントの表の道。会話の道でなければ undefined。 */
const handleAccounts = async (accounts: Accounts, method: string, path: string, body: () => Promise<unknown>): Promise<Reply | undefined> => {
  if (path === ACCOUNT_PATHS.root) {
    if (method === 'GET') return { status: 200, body: accounts.list() };
    if (method !== 'POST') return undefined;
    const opts = parseAddAccount(await body());
    return opts ? { status: 200, body: accounts.add(opts) } : { status: 400, body: { error: 'label と kind: profile が要ります' } };
  }
  if (method !== 'POST' || !path.startsWith(ACCOUNT_PATHS.prefix)) return undefined;
  const [id, op] = path.slice(ACCOUNT_PATHS.prefix.length).split('/').map(decodeURIComponent);
  if (op !== 'remove') return undefined;
  return accounts.remove(id) ? { status: 200 } : { status: 409, body: { error: '消せないアカウントです' } };
};

/** 添付つきの送信の本文の上限。base64 で 3 分の 4 に膨らむので、画面の上限（中身の合計 20MB）より大きく取る。 */
const SEND_BODY_BYTES = 28 * 1024 * 1024;
/** 大きな本文を受ける道なら、その上限。ほかは undefined で、サーバーの既定に任せる。 */
export const bodyLimitOf = (path: string): number | undefined => (path.startsWith(CONVERSATION_PATHS.prefix) && path.endsWith('/send') ? SEND_BODY_BYTES : undefined);

const isAttachment = (a: unknown): a is Attachment => {
  const b = a as Partial<Attachment> | null;
  return typeof b?.name === 'string' && typeof b.mediaType === 'string' && typeof b.data === 'string' && b.data !== '';
};

const parseSend = (body: unknown): SendMessage | { error: string } => {
  const b = body as Partial<SendMessage>;
  const attachments: unknown[] = Array.isArray(b?.attachments) ? b.attachments : [];
  if (!attachments.every(isAttachment)) return { error: '添付には name と mediaType と data が要ります' };
  const unknown = attachments.find((a) => !isAttachable(a.mediaType));
  if (unknown) return { error: `${unknown.name} は添付できません。画像（PNG・JPEG・GIF・WebP）、PDF、文字だけのファイルを添付できます` };
  if (typeof b?.clientId !== 'string' || !b.clientId || typeof b.text !== 'string' || !(b.text.trim() || attachments.length)) return { error: 'clientId と、text か添付が要ります' };
  return { clientId: b.clientId, text: b.text, ...(attachments.length ? { attachments: attachments.map(({ name, mediaType, data }) => ({ name, mediaType, data })) } : {}) };
};

const isAnswer = (a: unknown): a is PendingAnswer => {
  const b = a as Partial<{ kind: string; allow: unknown; answers: unknown }> | undefined;
  if (b?.kind === 'permission') return typeof b.allow === 'boolean';
  return b?.kind === 'question' && typeof b.answers === 'object' && b.answers !== null;
};

/** 人間が画面で見た身元。文字列でない項目は、渡されなかったものとして扱う。 */
const parseSeen = (v: unknown): SeenIdentity | undefined => {
  if (typeof v !== 'object' || v === null) return undefined;
  const { email, organization } = v as Record<string, unknown>;
  return { ...(typeof email === 'string' ? { email } : {}), ...(typeof organization === 'string' ? { organization } : {}) };
};

const parsePage = (q: URLSearchParams): PageOptions => {
  const n = (k: string): number | undefined => (q.has(k) && Number.isInteger(Number(q.get(k))) ? Number(q.get(k)) : undefined);
  const before = n('before');
  const limit = n('limit');
  return { ...(before === undefined ? {} : { before }), ...(limit === undefined ? {} : { limit }) };
};

type Options = {
  dataDir: string;
  bus: Bus;
  driver: Driver;
  platform: PlatformEnv;
  titleOf?: (claudeSessionId: string, renamedOnly?: boolean) => Promise<string | undefined>;
  holdReason?: (id: string) => string | undefined;
  hooks?: Hooks;
  /** 見るだけの一覧の読む元。省くと SDK の一覧とセッション記録を読む。 */
  observed?: ObservedSources;
  handover?: Handover;
  /** OS の端末へ渡してから、端末の claude の記録を待つ上限（ミリ秒）。テストは縮める。 */
  terminalStartMs?: number;
  /** 止まったのを見てから探し直すまでの間（ミリ秒）。テストは縮める。 */
  rescanMs?: number;
  /** セッション記録が変わったら呼ぶ口を登録し、外す関数を返す。省くと、一覧を読むときだけ読み直す。 */
  watchRecords?: (onChange: () => void) => () => void;
  /** 前の会話が引き継ぎ書を書くのを待つ上限（ミリ秒）。テストは縮める。 */
  handoverNoteMs?: number;
  /** durun-os の端末。省くと「durun-os の端末で続ける」と端末の道を断る。 */
  terminals?: Terminals;
  terminalCommand?: (opts: TerminalLaunchOptions) => TerminalCommand | undefined;
  /** 起こし直したとき、表の書き手の PID が生きているか。省くとシグナル 0 で問う。 */
  writerAlive?: (pid: number) => Promise<boolean>;
  /** 持つセッションに渡す MCP サーバーと、確認なしで使わせるツール。省くと渡さない。 */
  mcp?: (conversation: string) => Pick<LaunchOptions, 'mcpServers' | 'allowedTools'>;
};

/** dataDir に ':memory:' を渡すと、表をファイルに書かない（テスト用）。 */
export const createConversations = (opts: Options) => {
  const hooks = opts.hooks ?? createHooks();
  const memory = opts.dataDir === ':memory:';
  // コンテキストの表は会話の表と同じファイルに置き、会話の id で結ぶ。
  const db = openDatabase(memory ? ':memory:' : join(opts.dataDir, 'conversations.db'));
  const store = createConversationStore(db);
  const contexts = createContexts({ isAway: (id) => store.place(id) !== undefined, store: createContextStore(db), bus: opts.bus, docs: memory ? memoryDocFiles() : docFilesIn(join(opts.dataDir, 'contexts')) });
  // 足したアカウントの置き場所は、人間が使っている退避先と分けてデータディレクトリの下に置く。
  const accounts = createAccounts({ path: memory ? ':memory:' : join(opts.dataDir, 'accounts.db'), ...(memory ? {} : { root: join(opts.dataDir, 'accounts') }), bus: opts.bus });
  // 一覧の「端末で動いている」と引き取りの「生きている」は、同じ判定（同じ OS の開始時刻の覚え）を使う。
  const handover = opts.handover ?? defaultHandover(opts.platform);
  const observed = createObserved({ store, platform: opts.platform, liveness: async (r) => (await handover.liveness(r)).alive, ...opts.observed });
  const isObservedId = (id: string): boolean => {
    const row = store.get(id);
    return row ? isReleased(store, row) : observed.get(id) !== undefined;
  };
  const changes = createChanges({ cwdOf: (id) => (store.get(id) ?? observed.get(id))?.cwd });
  const history = createHistory({ store, bus: opts.bus, platform: opts.platform, rowOf: (id) => store.get(id) ?? observed.get(id), observed: isObservedId });
  const control = createConversationsControl({ store, bus: opts.bus, driver: opts.driver, history, platform: opts.platform, accounts, contexts, ...(opts.mcp ? { mcp: opts.mcp } : {}), hooks, observed, ...(opts.terminals ? { terminals: opts.terminals } : {}), ...(opts.terminalCommand ? { terminalCommand: opts.terminalCommand } : {}), handover, ...(opts.terminalStartMs === undefined ? {} : { terminalStartMs: opts.terminalStartMs }), ...(opts.rescanMs === undefined ? {} : { rescanMs: opts.rescanMs }), ...(opts.titleOf ? { titleOf: opts.titleOf } : {}), ...(opts.holdReason ? { holdReason: opts.holdReason } : {}) });
  const list = createConversationList({ store, bus: opts.bus, platform: opts.platform, liveOf: control.liveOf, observed, accountOf: accounts.accountOf, contextOf: contexts.contextOf, handoverOf: control.handoverOf, terminalOf: control.terminalOf, openingTerminal: control.openingTerminal });
  control.bindList(list);
  const contextHandover = createContextHandover({ store, contexts, accounts, history, control, look: { titleOf: (id) => store.get(id)?.title, conversationOf: list.conversationOf, dirKey: (dir) => dirKey(opts.platform, dir) }, ...(opts.handoverNoteMs === undefined ? {} : { noteMs: opts.handoverNoteMs }) });
  control.bindHandover(contextHandover);
  const reviews = createReviews({ db, bus: opts.bus, contexts, send: control.send });
  const ops = createConversationOps({ store, platform: opts.platform, driver: opts.driver, history, control, contextOf: contexts.contextOf, accountOf: accounts.accountOf });
  const places = createConversationPlaces({ store, contexts, history, control, conversationOf: list.conversationOf });
  // 起動のたびに、書き手の表のプロセスの生死を確かめてから、途中だった送信を会話ログと突き合わせる。
  const reconciled = control
    .recoverWriters(opts.writerAlive ?? ((pid) => Promise.resolve(isPidAlive(pid))))
    .catch(() => undefined)
    .then(() => control.reconcile())
    .catch(() => undefined);
  // 端末の道が渡すのは to: 'terminal' だけなので、返るのは端末の情報か undefined。
  const ptys = opts.terminals ? createPtyRoutes({ terminals: opts.terminals, platform: opts.platform, release: async (id, to, size) => (await control.release(id, to, size)) as PtyInfo | undefined }) : undefined;

  /** 見るだけの一覧を読み直して差分を流し、開いている履歴は端末が書いた分を読み足す。 */
  const refreshObserved = async (): Promise<void> => {
    const c = await observed.refresh();
    // 端末の claude の記録が現れたら、端末を待つ間は終わる。以後に記録が消えれば止まったとみなす。
    for (const sid of c.liveChanged) if (observed.liveOf(sid)) control.terminalSeen(sid);
    list.publishObserved(c);
    const released = store.all().filter((r) => c.liveChanged.includes(r.claudeSessionId)).map((r) => r.id);
    await Promise.all([...c.changed, ...released].map((id) => history.reload(id)));
  };
  const observedReady = refreshObserved().catch(() => undefined);
  const unwatch = opts.watchRecords?.(() => void refreshObserved().catch(() => undefined));

  /** method と path と本文から答えを作る。会話の道でなければ undefined。 */
  const handle = async (method: string, url: URL, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    const path = url.pathname;
    if (ptys && (path === PTY_PATHS.root || path.startsWith(PTY_PATHS.prefix))) {
      try {
        return await ptys.handle(method, path, body);
      } catch (e) {
        if (e instanceof NotFound) return { status: 404, body: { error: 'not found' } };
        if (e instanceof BadAccount) return { status: 400, body: { error: e.message } };
        if (e instanceof Refused) return { status: 409, body: { error: e.message } };
        throw e;
      }
    }
    const acc = await handleAccounts(accounts, method, path, body);
    if (acc) return acc;
    const ctx = handleContexts(contexts, method, path, body);
    if (ctx) return ctx;
    const ch = await handleChanges(changes, method, url);
    if (ch) return ch;
    const rv = await handleReviews(reviews, method, path, body).catch((e: unknown) => {
      if (e instanceof Refused) return { status: 409, body: { error: e.message } };
      throw e;
    });
    if (rv) return rv;
    if (path === CONVERSATION_PATHS.root) {
      if (method === 'GET') {
        await refreshObserved().catch(() => undefined);
        return { status: 200, body: list.list() };
      }
      if (method !== 'POST') return undefined;
      const start = parseStart(await body());
      if (!start) return { status: 400, body: { error: 'cwd に、あるディレクトリを渡してください' } };
      try {
        return { status: 200, body: control.start(start) };
      } catch (e) {
        if (e instanceof BadAccount) return { status: 400, body: { error: e.message } };
        throw e;
      }
    }
    if (!path.startsWith(CONVERSATION_PATHS.prefix)) return undefined;
    const [id, op] = path.slice(CONVERSATION_PATHS.prefix.length).split('/').map(decodeURIComponent);
    try {
      if (method === 'GET' && op === 'liveness') return { status: 200, body: await control.liveness(id) };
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
      if (method === 'POST' && op === 'account') {
        const b = (await body()) as { account?: unknown; confirm?: unknown; identity?: unknown };
        if (typeof b?.account !== 'string') return { status: 400, body: { error: 'account が要ります' } };
        const identity = parseSeen(b.identity);
        return { status: 200, body: await control.switchAccount(id, b.account, { confirm: b.confirm === true, ...(identity ? { identity } : {}) }) };
      }
      if (method === 'POST' && op === 'interrupt') {
        await control.interrupt(id);
        return { status: 200 };
      }
      if (method !== 'POST') return undefined;
      if (op === 'adopt') return { status: 200, body: await control.adopt(id) };
      if (op === 'release') {
        const b = (await body()) as { to?: unknown; cols?: unknown; rows?: unknown; launcher?: unknown } | undefined;
        const to = b?.to;
        if (to !== 'terminal' && to !== 'external') return { status: 400, body: { error: 'to は terminal か external です' } };
        const info = await control.release(id, to, sizeOf(b), b?.launcher === 'caller' ? 'caller' : 'server');
        return info ? { status: 200, body: info } : { status: 200 };
      }
      if (op === 'release-abort') {
        control.abortRelease(id);
        return { status: 200 };
      }
      if (op === 'send') {
        const msg = parseSend(await body());
        return 'error' in msg ? { status: 400, body: msg } : { status: 200, body: control.send(id, msg) };
      }
      return await operate(id, op, body);
    } catch (e) {
      if (e instanceof NotFound) return { status: 404, body: { error: 'not found' } };
      if (e instanceof Refused) return { status: 409, body: { error: e.message } };
      if (e instanceof NotRunning) return { status: 409, body: { error: '動いていません' } };
      if (e instanceof NoPending) return { status: 409, body: { error: '答えを待っているものがありません' } };
      if (e instanceof BadAccount) return { status: 400, body: { error: e.message } };
      throw e;
    }
  };

  /** 送信と答えのほかの操作。本文の形が違えば 400、今できなければ 409 で理由を返す。 */
  const operate = async (id: string, op: string | undefined, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    const b = ((await body()) ?? {}) as Record<string, unknown>;
    const str = (k: string): string | undefined => (typeof b[k] === 'string' && b[k] ? (b[k] as string) : undefined);
    if (op === 'commands') return { status: 200, body: control.commands(id) };
    if (op === 'command') {
      const name = str('name');
      return name ? { status: 200, body: control.command(id, name, str('args')) } : { status: 400, body: { error: 'name が要ります' } };
    }
    if (op === 'set-model') {
      if (typeof b.model !== 'string') return { status: 400, body: { error: 'model は文字列です（空文字で既定に戻します）' } };
      await control.setModel(id, b.model.trim());
      return { status: 200 };
    }
    if (op === 'edit-delivery' || op === 'cancel-delivery') {
      const clientId = str('clientId');
      if (!clientId) return { status: 400, body: { error: 'clientId が要ります' } };
      if (op === 'cancel-delivery') return { status: 200, body: control.cancelDelivery(id, clientId) };
      const text = str('text');
      return text?.trim() ? { status: 200, body: control.editDelivery(id, clientId, text) } : { status: 400, body: { error: 'text が要ります' } };
    }
    if (op === 'handover') {
      const note = str('note')?.trim();
      return { status: 200, body: await contextHandover.begin(id, note ? { note } : {}) };
    }
    if (op === 'discard' && b.confirm !== true) return { status: 400, body: { error: '破棄は戻せないので、人間に確かめてから confirm: true を渡してください' } };
    const simple: Record<string, () => void | Promise<void>> = {
      compact: () => ops.compact(id, str('instructions')),
      clear: () => ops.clear(id),
      resume: () => control.resume(id),
      stop: () => control.stop(id),
      archive: () => places.archive(id),
      trash: () => places.trash(id),
      restore: () => places.restore(id),
      discard: () => places.discard(id),
    };
    if (op && simple[op]) {
      await simple[op]();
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
    /** コンテキストの権威。MCP の命令 context が使う。 */
    contexts,
    /** 頼まれたレビューと、会話の作業フォルダの差分。MCP の命令 review が使う。 */
    reviews,
    changes,
    titleOf: (conversation: string): string | undefined => store.get(conversation)?.title,
    /** 会話の今の値。見るだけの会話も返す。 */
    conversationOf: list.conversationOf,
    /** 会話を足して送る口。MCP の命令 context の start と tell が使う。 */
    control: { start: control.start, send: control.send, deliveryOf: control.deliveryOf, launchOf: control.launchOf, isMismatched: control.isMismatched, hasUnsent: control.hasUnsent },
    /** 会話が自分の引き継ぎを始める口。MCP の命令 context の handover が使う。 */
    requestHandover: contextHandover.request,
    /** 会話の履歴の 1 ページ。MCP の命令 context が使う。 */
    historyPage: history.page,
    /** MCP の URL に入った会話の id から呼び手を決める。表に無い会話なら undefined。 */
    callerOf: (conversation: string): Caller | undefined => {
      const row = store.get(conversation);
      return row && { sessionId: row.claudeSessionId, conversation: row.id };
    },
    /** 確認待ちのある会話か。 */
    isAwaitingAnswer: control.isAwaitingAnswer,
    /** 止めていた送信を流し直す。確認が済むと自動で呼ばれる。 */
    releaseHeld: control.flush,
    /** 起こし直しの突き合わせが終わるまで待つ（テスト用）。 */
    reconciled,
    /** アプリが起きたフックを受ける口（SessionsHost.hooks）。 */
    hooks,
    /** 資源 conversation/<id> を読む前に、その会話を開いて資源に登録する。 */
    /** 見るだけの一覧を読み直す（テストと、記録の見張りの無いとき）。 */
    refreshObserved,
    prepareResource: async (resource: string): Promise<void> => {
      if (resource === CONVERSATIONS) await observedReady;
      const id = historyIdOf(resource);
      if (id) await history.open(id);
      const deliveriesId = deliveriesIdOf(resource);
      if (deliveriesId) control.ensureDeliveries(deliveriesId);
    },
    close: (): void => {
      unwatch?.();
      contextHandover.close();
      control.closeAll();
      store.close();
      accounts.close();
    },
  };
};

export const replyJson = (res: ServerResponse, r: Reply): void => {
  if (r.body === undefined) return void res.writeHead(r.status).end();
  res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
};

export type ConversationsService = ReturnType<typeof createConversations>;

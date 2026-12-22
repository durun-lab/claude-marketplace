import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, dialog, ipcMain, net, protocol, safeStorage, screen, session, shell } from 'electron';
import type { AddAccountOptions, AppManifest, AuthGrant, BrokeredRequest, Context, ContextSummary, PageOptions, PendingAnswer, Rect, SecretInput, SendMessage, SettingValue, StartOptions, SwitchAccountOptions } from '@durun-os/sdk';
import { ACCOUNT_PATHS, type AppCommands, CHANGES_PATHS, CONTEXT_PATHS, type ContextOp, CONVERSATION_OPS, CONVERSATION_PATHS, HANDOVER_TIMEOUT_MS, type HostCall, type HostReply, type OsTerminalLaunch, PTY_PATHS, REVIEW_PATHS, TOKEN_FILE_NAME } from '@durun-os/server/protocol';
import { leavesOf, reduce, replacedLeaves, restore, UNDOABLE } from '@durun-os/system/layout';
import type { Boot, BusDecl, LayoutAction, LayoutDoc, LayoutNode, LeafCounts, Metrics, OuterWindow, ServerStatus } from '@durun-os/system/types';
import { createAttentionHost } from './attention.ts';
import { type AppRef, createAuth } from './auth.ts';
import { createBindings } from './bindings.ts';
import { linkBus } from './busLink.ts';
import { createCommandLink } from './commandLink.ts';
import { createConfirmLink } from './confirmLink.ts';
import { createContextWindows } from './contexts.ts';
import { createDeviceLink } from './deviceLink.ts';
import { createDevLink } from './devLink.ts';
import { listDir, readContent, rootsOf } from './files.ts';
import { devIndexHtml } from './devAssets.ts';
import { createOuters } from './outer.ts';
import { createOsCalls } from './osCalls.ts';
import { launchOsTerminal } from './osTerminal.ts';
import { createPanes } from './panes.ts';
import { createStore } from './persist.ts';
import { linkServer } from './serverLink.ts';
import { createSecrets } from './secrets.ts';
import { fetchImage } from './imageFetch.ts';
import { createSettings, IMAGE_MAX_BYTES } from './settings.ts';
import { migrateUserData, userDataDir } from './userData.ts';

const PORT = Number(process.env.DURUN_OS_PORT ?? 7340);
const SERVER = `http://127.0.0.1:${PORT}`;
const DATA_DIR = process.env.DURUN_OS_DATA_DIR ?? join(homedir(), '.durun-os');
/** 互換のアプリが包む、いまのダッシュボード。 */
const LEGACY_PORT = Number(process.env.DURUN_DASHBOARD_PORT ?? 7337);
const SHELL_ORIGIN = 'app://shell';
const METRICS_MS = 2000;
/** 起動から撮るまで。試しのスクリプトが長いときは DURUN_OS_SHOT_DELAY で延ばす。 */
const SHOT_DELAY_MS = Number(process.env.DURUN_OS_SHOT_DELAY) || 4000;

// setPath は app ready より前に呼ぶ。DURUN_OS_USER_DATA を付けたときは持ち越さない（分離のため）。
const oldUserData = app.getPath('userData');
app.setPath('userData', userDataDir(process.env, DATA_DIR));
if (!process.env.DURUN_OS_USER_DATA) migrateUserData(oldUserData, app.getPath('userData'));
app.setAppUserModelId('dev.durun.os');
// 人間がほかの窓で作業している間も、貸したペインをエージェントが操作する。窓が隠れたと見て描画を止めると、CDP の入力が返らない。
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// シェルはサーバーとは別のオリジンで配る。ペインがサーバーのオリジンを名乗っても、シェルの IPC には届かない。
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const store = createStore(join(app.getPath('userData'), 'workspace'));
const settings = createSettings(join(app.getPath('userData'), 'workspace'));
const bindings = createBindings(join(app.getPath('userData'), 'workspace'));
let doc: LayoutDoc = store.loadDoc();
let win: BrowserWindow | null = null;
const metrics: Metrics = { memoryMb: 0, processes: 0 };
/** 画面（窓）ごとの葉の内訳。窓をまたいだ合計を Metrics に載せる。 */
const leavesByWindow = new Map<number, LeafCounts>();
const sumLeaves = (): LeafCounts => {
  const t: LeafCounts = { active: 0, hidden: 0, suspended: 0, failed: 0 };
  for (const c of leavesByWindow.values()) for (const k of Object.keys(t) as (keyof LeafCounts)[]) t[k] += c[k];
  return t;
};
/** 画面（窓）ごとの、起きている葉を持つアプリ。葉は窓をまたいで動くので、合わせてからバスへ渡す。 */
const awakeByWindow = new Map<number, string[]>();
const unionAwake = (): string[] => [...new Set([...awakeByWindow.values()].flat())].sort();
const SUSPEND_AFTER_MS =Number(process.env.DURUN_OS_SUSPEND_AFTER) || undefined;

/** ホストの窓の画面にだけ送る。タスクバーが使う値。 */
const send = (channel: string, value: unknown): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
};
/** 外へ出した窓を含め、全部の画面に送る。木とペインの様子はどの窓でも描く。 */
const broadcast = (channel: string, ...args: unknown[]): void => {
  for (const w of [win, ...outers.all()]) if (w && !w.isDestroyed()) w.webContents.send(channel, ...args);
};

const blocked = (url: string): boolean => {
  if (!URL.canParse(url)) return true;
  const u = new URL(url);
  if (!['http:', 'https:', 'about:'].includes(u.protocol)) return true;
  return ['127.0.0.1', 'localhost'].includes(u.hostname) && [String(PORT), String(LEGACY_PORT)].includes(u.port);
};

let nextId = Date.now();
const newId = (): string => `n${(nextId++).toString(36)}`;

/** ビューは、葉が mount されたときに画面が resume で作らせる。見せたことのない葉と休んでいる葉の分は持たない。 */
const syncPanes = (): void => panes.keepOnly(leavesOf(doc, 'browser'));

const HISTORY_LIMIT = 100;
const past: LayoutDoc[] = [];
const future: LayoutDoc[] = [];
const sendLayout = (): void => broadcast('layout', { doc, history: { canUndo: past.length > 0, canRedo: future.length > 0 } });

/** undo と redo。木を戻しても、葉の保存値は残しているので、閉じた葉は前の中身で開き直る。 */
const travel = (from: LayoutDoc[], to: LayoutDoc[]): LayoutDoc | undefined => {
  const target = from.pop();
  if (!target) return undefined;
  to.push(doc);
  return restore(target, doc);
};

const apply = (action: LayoutAction): void => {
  const before = doc;
  let next: LayoutDoc | undefined;
  if (action.type === 'undo') next = travel(past, future);
  else if (action.type === 'redo') next = travel(future, past);
  else next = reduce(doc, action, newId);
  // 当てられなかったときも送り返す。画面はドラッグ中の仮の値を、木が届いたときに捨てる。
  if (!next || next === doc) {
    outers.sync();
    return sendLayout();
  }
  if (UNDOABLE(action)) {
    past.push(doc);
    if (past.length > HISTORY_LIMIT) past.shift();
    future.length = 0;
  }
  // 葉のアプリを替えたら、前のアプリの保存値は合わないので捨てる。元に戻す・やり直すで替わるときも同じ。
  for (const leaf of replacedLeaves(doc, next)) store.dropState(leaf);
  doc = next;
  store.saveDoc(doc);
  syncPanes();
  outers.sync();
  sendLayout();
  attention.view();
  if (action.type === 'undo' || action.type === 'redo') contexts.travelled(before, doc);
};

const panes = createPanes({
  get win() {
    if (!win) throw new Error('ウィンドウがまだありません');
    return win;
  },
  blocked,
  publish: (v) => broadcast('pane:view', v),
  onUrl: (paneId, url) => {
    const leaf = doc.nodes[paneId];
    if (leaf?.kind === 'leaf' && leaf.intent.target !== url) apply({ type: 'intent', leaf: paneId, intent: { ...leaf.intent, target: url } });
  },
  onLeases: (rows) => link.setLeases(rows),
  onImage: (paneId, url) => broadcast('pane:image', paneId, url),
});

const outers = createOuters({
  doc: () => doc,
  apply: (a) => apply(a),
  create: (o: OuterWindow) => {
    const w = new BrowserWindow({ ...o.bounds, frame: false, show: false, minWidth: 200, minHeight: 120, title: 'durun-os', backgroundColor: '#ece9d8', webPreferences: shellPrefs() });
    prepareShell(w);
    // 掴んだまま出てくる窓なので、手前に出しても入力は奪わない。
    w.once('ready-to-show', () => w.showInactive());
    // 外の窓の画面の操作を試す。見出しのドラッグなど、外の窓の中から始まる操作の代わり。
    const evalOuter = process.env.DURUN_OS_EVAL_OUTER;
    if (evalOuter) w.webContents.once('did-finish-load', () => void w.webContents.executeJavaScript(evalOuter).catch((e: Error) => console.error(e.message)));
    void w.loadURL(`${SHELL_ORIGIN}/index.html`);
    return w;
  },
  host: () => win,
  release: (w) => panes.release(w),
});

const outerViews = (): Electron.WebContents[] => outers.ordered().map((w) => w.webContents);
const runAgentCommand = createCommandLink(() => (win && !win.isDestroyed() ? [win.webContents, ...outerViews()] : outerViews()), outerViews);
const pushOuterStates = createDeviceLink({ host: () => win?.webContents, outers: outerViews });

const answerOs = createOsCalls({ doc: () => doc, apply: (a) => apply(a), ask: createConfirmLink(() => win?.webContents), titleOf: (id) => attention.conversation(id)?.title });

const answerAgent = async (c: HostCall): Promise<HostReply> => {
  if (c.type === 'command') return runAgentCommand(c);
  if (c.type === 'os' || c.type === 'open') return answerOs(c);
  return panes.run(c.paneId, c.sessionId, c.method, c.params ?? {});
};

let serverStatus: ServerStatus | undefined;
const link = linkServer({
  base: SERVER,
  tokenFile: join(DATA_DIR, TOKEN_FILE_NAME),
  onCall: (c) => answerAgent(c),
  onConnected: () => void auth.pushState(),
  onStatus: (s) => {
    serverStatus = s;
    send('server', s);
  },
});

// Linux の basic_text は鍵を持たない保存なので、使えないものとして扱う。
const cipher = {
  available: (): boolean => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: (plain: string): Buffer => safeStorage.encryptString(plain),
  decrypt: (data: Buffer): string => safeStorage.decryptString(data),
};

/** 許すかどうかの確認は、アプリの画面ではなくメインが OS のダイアログで出す。 */
const confirmGrant = async (a: AppRef, provider: string, scope: string): Promise<boolean> => {
  const opts = { type: 'question' as const, buttons: ['許す', '許さない'], defaultId: 1, cancelId: 1, title: '認証', message: `${a.title}: ${provider} / ${scope}` };
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
};

const auth = createAuth({
  secrets: createSecrets(join(app.getPath('userData'), 'workspace'), cipher),
  confirm: confirmGrant,
  push: (state) => link.pushAuth(state),
  relay: (body) => link.authFetch(body),
  changed: (snap) => broadcast('auth:changed', snap),
});

const busLink = linkBus({ base: SERVER, tokenFile: join(DATA_DIR, TOKEN_FILE_NAME), onMessage: (m) => (broadcast('bus', m), attention.handle(m), contexts.handle(m)) });

const outerById = (id: string): BrowserWindow | undefined => outers.all().find((w) => outers.idOf(w.webContents) === id);
const attention = createAttentionHost({ read: (r) => busLink.read(r), doc: () => doc, apply: (a) => apply(a), host: () => win, outer: outerById, windows: () => [win, ...outers.all()].flatMap((w) => (w ? [w] : [])), setting: (k) => settings.get(k), broadcast, openContext: (id) => contexts.ensureOpen(id) });

const contextPath = (id: string, sub = ''): string => `${CONTEXT_PATHS.prefix}${encodeURIComponent(id)}${sub}`;
const contexts = createContextWindows({
  post: (id: string, op: ContextOp) => link.conversations('POST', contextPath(id, `/${op}`), {}) as Promise<ContextSummary>,
  members: async (id) => ((await link.conversations('GET', contextPath(id))) as Context).members.flatMap((m) => attention.conversation(m.conversation) ?? []),
  read: (r) => busLink.read(r),
  doc: () => doc,
  apply: (a) => apply(a),
});

/** サーバーが使う設定を知らせる。OSC の受信口と、会話を足すときの上限はサーバーが持つ。MIDI は画面が設定を直接読む。 */
const applyServerSettings = (): void => {
  link.setContextLimits({ maxDepth: Number(settings.get('conversations.addDepth')), maxRunning: Number(settings.get('conversations.maxRunning')) });
  link.setOsc(Number(settings.get('devices.oscPort')) || 0, settings.get('devices.oscScope') === 'lan' ? 'lan' : 'local');
  link.setOscStates({ to: String(settings.get('devices.oscReply') ?? '') });
};

const registerIpc = (): void => {
  ipcMain.handle('dev:info', () => devLink.info());
  ipcMain.on('dev:recycle', (e) => e.sender.reload());
  ipcMain.on('bus:declare', (_e, apps: BusDecl[]) => busLink.declare(apps));
  ipcMain.on('bus:awake', (e, apps: string[]) => {
    const id = e.sender.id;
    if (!awakeByWindow.has(id)) e.sender.once('destroyed', () => (awakeByWindow.delete(id), busLink.awake(unionAwake())));
    awakeByWindow.set(id, apps);
    busLink.awake(unionAwake());
  });
  ipcMain.handle('bus:emit', (_e, app: string, name: string, resource?: string) => busLink.emit(app, name, resource));
  ipcMain.handle('bus:read', (_e, resource: string) => busLink.read(resource));
  ipcMain.handle('boot', (e): Boot => ({ doc, states: store.states(), serverBase: SERVER, legacyBase: `http://127.0.0.1:${LEGACY_PORT}`, startedAt: Date.now(), winId: outers.idOf(e.sender), settings: settings.doc(), bindings: bindings.list(), suspendAfterMs: SUSPEND_AFTER_MS }));
  // 値が変わったら、外へ出した窓を含む全部の画面へ配る。書いた画面にも返し、どの画面も同じ値から描く。
  ipcMain.on('settings:declare', (_e, apps: Pick<AppManifest, 'id' | 'settings'>[]) => settings.declare(apps));
  ipcMain.on('settings:set', (_e, key: string, value: SettingValue) => {
    if (settings.set(key, value)) (broadcast('settings', settings.doc()), applyServerSettings(), attention.view());
  });
  ipcMain.on('settings:reset', (_e, key: string) => {
    if (settings.reset(key)) (broadcast('settings', settings.doc()), applyServerSettings(), attention.view());
  });
  ipcMain.handle('settings:image', (_e, key: string, type: string, bytes: ArrayBuffer) => {
    const ok = settings.setImage(key, type, new Uint8Array(bytes));
    if (ok) broadcast('settings', settings.doc());
    return ok;
  });
  ipcMain.handle('settings:imageUrl', async (_e, key: string, url: string) => {
    const got = await fetchImage(String(url), IMAGE_MAX_BYTES);
    const ok = got !== undefined && settings.setImage(key, got.type, got.bytes);
    if (ok) broadcast('settings', settings.doc());
    return ok;
  });
  ipcMain.on('osc:states', (_e, states: { address: string; value: number }[]) => link.setOscStates({ states }));
  ipcMain.on('bindings:set', (_e, rows: unknown) => (bindings.set(rows), broadcast('bindings', bindings.list())));
  ipcMain.on('dispatch', (_e, a: LayoutAction) => apply(a));
  ipcMain.handle('attention', () => attention.current());
  ipcMain.on('attention:reveal', (_e, id: string) => void attention.reveal(id));
  ipcMain.on('attention:inbox', () => attention.openInbox());
  ipcMain.on('commands:declare', (e, apps: AppCommands[]) => {
    if (e.sender === win?.webContents) link.setCommands(apps);
  });
  ipcMain.on('state', (e, leafId: string, version: number, value: unknown) => {
    store.saveState(leafId, version, value);
    // 葉が別の窓へ移ったとき、移った先の画面が今の中身で開けるよう、ほかの画面にも知らせる。
    for (const w of [win, ...outers.all()]) if (w && !w.isDestroyed() && w.webContents !== e.sender) w.webContents.send('state', leafId, version, value);
  });
  // ホストの画面から来たドラッグ（引き抜いた直後）は、ホストの画面が自分で戻す判定をするので中継しない。
  ipcMain.on('win:drag', (e, id: string, x: number, y: number, ox: number, oy: number, plain?: boolean) => outers.drag(id, x, y, ox, oy, e.sender !== win?.webContents, plain));
  ipcMain.on('win:drop', (e, id: string, x: number, y: number, ox: number, oy: number, plain?: boolean) => outers.drop(id, x, y, ox, oy, e.sender !== win?.webContents, plain));
  ipcMain.on('win:op', (_e, id: string, op: 'minimize' | 'maximize') => outers.op(id, op));
  ipcMain.handle('auth:list', () => auth.snapshot());
  ipcMain.handle('auth:request', (_e, a: AppRef, provider: string, scope: string) => auth.request(a, provider, scope));
  ipcMain.handle('auth:fetch', (_e, appId: string, provider: string, scope: string, req: BrokeredRequest) => auth.fetch(appId, provider, scope, req));
  ipcMain.handle('auth:setSecret', (_e, provider: string, input: SecretInput) => auth.setSecret(provider, input));
  ipcMain.handle('auth:removeSecret', (_e, provider: string) => auth.removeSecret(provider));
  ipcMain.handle('auth:revoke', (_e, grant: AuthGrant) => auth.revoke(grant));
  ipcMain.handle('sessions', () => link.sessions());
  ipcMain.handle('conversations:list', () => link.conversations('GET', CONVERSATION_PATHS.root));
  ipcMain.handle('conversations:start', (_e, opts: StartOptions) => link.conversations('POST', CONVERSATION_PATHS.root, opts));
  ipcMain.handle('conversations:send', (_e, id: string, msg: SendMessage) => link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/send`, msg));
  ipcMain.handle('conversations:interrupt', async (_e, id: string) => void (await link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/interrupt`, {})));
  ipcMain.handle('conversations:answer', async (_e, id: string, pendingId: string, answer: PendingAnswer) => void (await link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/answer`, { pendingId, answer })));
  ipcMain.handle('conversations:op', (_e, id: string, op: string, body: unknown) => {
    // 画面から渡る名前なので、決まった操作の道だけに通す。
    if (!(CONVERSATION_OPS as readonly string[]).includes(op)) throw new Error(`知らない操作です: ${op}`);
    return link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/${op}`, body ?? {});
  });
  ipcMain.handle('conversations:account', (_e, id: string, account: string, opts: SwitchAccountOptions) => link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/account`, { account, confirm: opts.confirm === true, ...(opts.identity ? { identity: opts.identity } : {}) }));
  ipcMain.handle('accounts:list', () => link.conversations('GET', ACCOUNT_PATHS.root));
  ipcMain.handle('accounts:add', (_e, opts: AddAccountOptions) => link.conversations('POST', ACCOUNT_PATHS.root, opts));
  ipcMain.handle('accounts:remove', (_e, id: string) => link.conversations('POST', `${ACCOUNT_PATHS.prefix}${encodeURIComponent(id)}/remove`, {}));
  ipcMain.handle('accounts:login', (_e, id: string) => link.conversations('POST', `${ACCOUNT_PATHS.prefix}${encodeURIComponent(id)}/login`, {}));
  ipcMain.handle('conversations:adopt', (_e, id: string) => link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/adopt`, {}));
  ipcMain.handle('conversations:release', async (_e, id: string, to: 'terminal' | 'external') => {
    const base = `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}`;
    // OS の端末は、人間がボタンを押した直後で前面にいるこのプロセスから起動し、窓を前に出す。
    const r = (await link.conversations('POST', `${base}/release`, { to, ...(to === 'external' ? { launcher: 'caller' } : {}) })) as { launch?: OsTerminalLaunch };
    if (!r.launch) return;
    try {
      await launchOsTerminal(r.launch);
    } catch (e) {
      await link.conversations('POST', `${base}/release-abort`, {}).catch(() => undefined);
      throw new Error(`端末を開けませんでした: ${(e as Error).message}`);
    }
  });
  ipcMain.handle('conversations:page', (_e, id: string, opts: PageOptions) => {
    const q = new URLSearchParams(Object.entries(opts).filter(([k, v]) => k !== 'leaf' && v !== undefined).map(([k, v]) => [k, String(v)]));
    return link.conversations('GET', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/history?${q}`);
  });
  ipcMain.handle('contexts:list', () => link.conversations('GET', CONTEXT_PATHS.root));
  ipcMain.handle('contexts:read', (_e, id: string) => link.conversations('GET', contextPath(id)));
  ipcMain.handle('contexts:doc', (_e, id: string, ref: string) => link.conversations('GET', contextPath(id, `/docs/${encodeURIComponent(ref)}`)));
  ipcMain.handle('contexts:update', (_e, id: string, about: unknown) => link.conversations('POST', contextPath(id, '/update'), about));
  ipcMain.handle('contexts:updateDoc', (_e, id: string, ref: string, change: unknown) => link.conversations('POST', contextPath(id, `/docs/${encodeURIComponent(ref)}/update`), change));
  ipcMain.handle('contexts:close', (_e, id: string) => contexts.close(id));
  ipcMain.handle('contexts:reopen', (_e, id: string) => contexts.reopen(id));
  ipcMain.handle('contexts:handover', (_e, id: string, opts: { note?: string }) => link.conversations('POST', `${CONVERSATION_PATHS.prefix}${encodeURIComponent(id)}/handover`, opts, HANDOVER_TIMEOUT_MS));
  const changesPath = (id: string, sub: string, q: Record<string, string>): string => `${CHANGES_PATHS.prefix}${encodeURIComponent(id)}${sub}?${new URLSearchParams(q)}`;
  ipcMain.handle('changes:list', (_e, id: string, base: string) => link.conversations('GET', changesPath(id, '', { base })));
  ipcMain.handle('changes:file', (_e, id: string, base: string, path: string) => link.conversations('GET', changesPath(id, '/file', { base, path })));
  ipcMain.handle('changes:branches', (_e, id: string) => link.conversations('GET', changesPath(id, '/refs', {})));
  ipcMain.handle('reviews:answer', (_e, id: string, msg: SendMessage) => link.conversations('POST', `${REVIEW_PATHS.prefix}${encodeURIComponent(id)}/answer`, msg));
  ipcMain.handle('files:list', (_e, path: string) => listDir(path));
  ipcMain.handle('files:roots', () => rootsOf(process.platform, homedir()));
  ipcMain.handle('files:read', (_e, path: string) => readContent(path));
  ipcMain.handle('files:open', async (_e, path: string) => {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  });
  const ptyPath = (id: string, op: string): string => `${PTY_PATHS.prefix}${encodeURIComponent(id)}/${op}`;
  ipcMain.handle('pty:list', () => link.conversations('GET', PTY_PATHS.root));
  ipcMain.handle('pty:open', (_e, opts: { conversation?: string; cwd?: string; cols: number; rows: number }) => link.conversations('POST', PTY_PATHS.root, opts));
  ipcMain.handle('pty:write', async (_e, id: string, data: string) => void (await link.conversations('POST', ptyPath(id, 'write'), { data })));
  ipcMain.handle('pty:resize', async (_e, id: string, cols: number, rows: number) => void (await link.conversations('POST', ptyPath(id, 'resize'), { cols, rows })));
  ipcMain.handle('pty:kill', async (_e, id: string) => void (await link.conversations('POST', ptyPath(id, 'kill'), {})));
  ipcMain.on('ready', (e) => {
    // 起動の計測と試しのスクリプトは、ホストの窓が描き終えたときだけ。
    if (e.sender !== win?.webContents) return;
    metrics.startupMs = Math.round(performance.now());
    console.log(`startup ${metrics.startupMs}ms`);
    send('metrics', metrics);
    pushOuterStates();
    if (serverStatus) send('server', serverStatus);
    autoLend();
    if (process.env.DURUN_OS_SHOT) setTimeout(() => void shot(process.env.DURUN_OS_SHOT ?? ''), SHOT_DELAY_MS);
  });
  ipcMain.on('switch', (_e, ms: number) => {
    metrics.switchMs = Math.round(ms);
    console.log(`switch ${metrics.switchMs}ms`);
  });
  ipcMain.on('leaves', (e, counts: LeafCounts) => {
    if (!leavesByWindow.has(e.sender.id)) e.sender.once('destroyed', () => leavesByWindow.delete(e.sender.id));
    leavesByWindow.set(e.sender.id, counts);
    metrics.leaves = sumLeaves();
  });
  ipcMain.on('pane:place', (e, id: string, r: Rect) => panes.place(id, r, BrowserWindow.fromWebContents(e.sender)));
  ipcMain.handle('pane:freeze', (e, id: string) => panes.freeze(id, BrowserWindow.fromWebContents(e.sender)));
  ipcMain.on('pane:navigate', (_e, id: string, url: string) => panes.navigate(id, url));
  ipcMain.on('pane:history', (_e, id: string, op: 'back' | 'forward' | 'reload') => panes.history(id, op));
  ipcMain.on('pane:lend', (_e, id: string, sessionId: string, name: string, minutes: number) => panes.lend(id, sessionId, name, minutes));
  ipcMain.on('pane:revoke', (_e, id: string) => panes.revoke(id));
  ipcMain.handle('pane:suspend', (_e, id: string) => panes.suspend(id));
  ipcMain.on('pane:resume', (_e, id: string, url: string) => panes.resume(id, url));
  ipcMain.on('pane:hello', (_e, id: string) => panes.republish(id));
};

/** 試すときだけ使う。DURUN_OS_AUTOLEND=セッションの id:分 で、最初のペインを起動直後に貸す。 */
const autoLend = (): void => {
  const [sessionId, minutes] = (process.env.DURUN_OS_AUTOLEND ?? '').split(':');
  const first = leavesOf(doc, 'browser')[0];
  if (sessionId && first) panes.lend(first, sessionId, sessionId, Number(minutes) || 5);
  // 窓やペインが隠れている間もエージェントが操作できるかを試す。
  if (process.env.DURUN_OS_HIDE === 'minimize') win?.minimize();
  if (process.env.DURUN_OS_HIDE === 'freeze' && first) void panes.freeze(first);
  // ホストの窓の大きさを変えたときの追従を試す。DURUN_OS_RESIZE=ミリ秒:幅:高さ。
  const [after, rw, rh] = (process.env.DURUN_OS_RESIZE ?? '').split(':').map(Number);
  if (after && rw && rh) setTimeout(() => win?.setSize(rw, rh), after);
  // Windows のブラウザの戻る・進むを模擬して試す。DURUN_OS_APPCMD=ミリ秒:back|forward,…（本物のマウスは動かさない）。
  for (const step of (process.env.DURUN_OS_APPCMD ?? '').split(',').filter(Boolean)) {
    const [after, dir] = step.split(':');
    setTimeout(() => win?.emit('app-command', {}, dir === 'back' ? 'browser-backward' : 'browser-forward'), Number(after));
  }
  // 画面の操作を試す。人間のクリックの代わりに、シェルの中でスクリプトを動かす。
  if (process.env.DURUN_OS_EVAL && win) console.log(`content ${JSON.stringify(screen.dipToScreenRect(win, win.getContentBounds()))} scale ${screen.getDisplayMatching(win.getBounds()).scaleFactor}`);
  if (process.env.DURUN_OS_EVAL) void win?.webContents.executeJavaScript(process.env.DURUN_OS_EVAL).catch((e: Error) => console.error(e.message));
};

/** ビューと子ウィンドウを含めた画面そのものを撮る。capturePage はビューを含まない。 */
const shot = (file: string): Promise<void> => {
  if (!win) return Promise.resolve();
  // 外へ出した窓も写るよう、全部の窓を囲む四角を撮る。
  const rects = [win, ...outers.all()].map((w) => screen.dipToScreenRect(w, w.getBounds()));
  const x0 = Math.min(...rects.map((q) => q.x));
  const y0 = Math.min(...rects.map((q) => q.y));
  const r = { x: x0, y: y0, width: Math.max(...rects.map((q) => q.x + q.width)) - x0, height: Math.max(...rects.map((q) => q.y + q.height)) - y0 };
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\' -Name W -Namespace N',
    '[N.W]::SetProcessDPIAware() | Out-Null',
    `$b = New-Object System.Drawing.Bitmap ${r.width}, ${r.height}`,
    '$g = [System.Drawing.Graphics]::FromImage($b)',
    `$g.CopyFromScreen(${r.x}, ${r.y}, 0, 0, $b.Size)`,
    `$b.Save('${file.replace(/\\/g, '/')}')`,
  ].join('; ');
  return new Promise((resolve) => execFile('powershell', ['-NoProfile', '-Command', script], () => {
    console.log(`shot ${file}`);
    if (process.env.DURUN_OS_QUIT_AFTER_SHOT) app.quit();
    resolve();
  }));
};

/** 開発のときだけ、アプリの ESM を見張って全部の画面へ知らせる。DURUN_OS_DEV=1 で有効（scripts/dev.mjs が ESM を作る）。 */
const DEV = process.env.DURUN_OS_DEV === '1';
const devLink = createDevLink({ dist: __dirname, enabled: DEV, reloadLimit: Number(process.env.DURUN_OS_DEV_RELOAD_LIMIT) || undefined, built: (a) => broadcast('dev:app-built', a) });

const serveShell = (): void => {
  const root = __dirname;
  protocol.handle('app', (req) => {
    const image = /^\/images\/([^/]+)\/([^/]+)$/.exec(new URL(req.url).pathname);
    if (image) {
      const file = settings.imagePath(decodeURIComponent(image[1] ?? ''), decodeURIComponent(image[2] ?? ''));
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('not found', { status: 404 });
    }
    const path = normalize(join(root, decodeURIComponent(new URL(req.url).pathname)));
    if (!path.startsWith(root)) return new Response('forbidden', { status: 403 });
    if (DEV && path === join(root, 'index.html')) return new Response(devIndexHtml(readFileSync(path, 'utf8')), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    return net.fetch(pathToFileURL(path).toString());
  });
};

function shellPrefs(): Electron.WebPreferences {
  return { preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true };
}

/** シェルを載せる窓に共通の設定。ホストの窓にも外へ出した窓にも使う。 */
function prepareShell(w: BrowserWindow): void {
  w.setMenuBarVisibility(false);
  if (process.env.DURUN_OS_SHOT || process.env.DURUN_OS_EVAL) w.setAlwaysOnTop(true);
  w.webContents.on('console-message', (e) => console.log('[shell]', e.message));
  // シェル自身は app:// の外へ移らない。
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(SHELL_ORIGIN)) e.preventDefault();
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Windows のマウスの進む・戻るボタン（と、キーボードのブラウザキー）。位置は分からないので手前の葉へ届く。
  w.on('app-command', (_e, cmd) => {
    if (cmd === 'browser-backward') w.webContents.send('mouse:button', 'back');
    else if (cmd === 'browser-forward') w.webContents.send('mouse:button', 'forward');
  });
}

const createWindow = (): void => {
  const bounds = doc.windows[0]?.bounds;
  win = new BrowserWindow({ ...bounds, show: false, title: 'durun-os', backgroundColor: '#3a6ea5', webPreferences: shellPrefs() });
  prepareShell(win);
  win.once('ready-to-show', () => win?.show());
  win.on('close', () => {
    if (!win) return;
    outers.quit();
    const [w] = doc.windows;
    if (w) doc = { ...doc, windows: [{ ...w, bounds: win.getBounds() }, ...doc.windows.slice(1)] };
    store.saveDoc(doc);
  });
  win.on('closed', () => app.quit());
  syncPanes();
  outers.sync();
  void win.loadURL(`${SHELL_ORIGIN}/index.html`);
  setInterval(() => {
    const all = app.getAppMetrics();
    metrics.memoryMb = Math.round(all.reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024);
    metrics.processes = all.length;
    send('metrics', metrics);
    // メモリの増減を、葉の内訳と並べて読むための行。
    if (process.env.DURUN_OS_LOG_METRICS) console.log(`metrics memory=${metrics.memoryMb}MB processes=${metrics.processes} leaves=${JSON.stringify(metrics.leaves ?? {})}`);
  }, METRICS_MS);
};

// Web MIDI の許可は、シェルの app:// の画面にだけ与える（ペインの外のページには与えない）。ほかの許可は既定のまま。
const MIDI_PERMISSIONS = ['midi', 'midiSysex'];
const allowPermissions = (): void => {
  const fromShell = (url: string): boolean => url.startsWith(SHELL_ORIGIN);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done, details) => done(MIDI_PERMISSIONS.includes(permission) ? fromShell(details.requestingUrl) : true));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => (MIDI_PERMISSIONS.includes(permission) ? fromShell(origin) : true));
};

void app.whenReady().then(() => {
  allowPermissions();
  serveShell();
  registerIpc();
  applyServerSettings();
  createWindow();
  attention.start();
  contexts.start();
});

app.on('window-all-closed', () => app.quit());

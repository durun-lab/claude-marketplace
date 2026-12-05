import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, ipcMain, net, protocol, screen } from 'electron';
import { leavesOf, reduce } from '../layout.ts';
import type { Boot, LayoutAction, LayoutDoc, LayoutNode, Metrics, Rect, ServerStatus, SessionLite } from '../shared.ts';
import { createPanes } from './panes.ts';
import { createStore } from './persist.ts';
import { linkServer } from './serverLink.ts';

const PORT = Number(process.env.DURUN_DASHBOARD_PORT ?? 7337);
const SERVER = `http://127.0.0.1:${PORT}`;
const DATA_DIR = process.env.DURUN_DASHBOARD_DATA_DIR ?? join(homedir(), '.durun-dashboard');
const SHELL_ORIGIN = 'app://shell';
const METRICS_MS = 2000;
const FETCH_TIMEOUT_MS = 3000;
const SESSION_LIMIT = 12;
const SHOT_DELAY_MS = 4000;

if (process.env.SLICE_USER_DATA) app.setPath('userData', process.env.SLICE_USER_DATA);
app.setAppUserModelId('dev.durun.native-slice');
// 人間がほかの窓で作業している間も、貸したペインをエージェントが操作する。窓が隠れたと見て描画を止めると、CDP の入力が返らない。
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// シェルはダッシュボードのサーバーとは別のオリジンで配る。ペインがサーバーのオリジンを名乗っても、シェルの IPC には届かない。
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const store = createStore(join(app.getPath('userData'), 'workspace'));
let doc: LayoutDoc = store.loadDoc();
let win: BrowserWindow | null = null;
const metrics: Metrics = { memoryMb: 0, processes: 0 };

const send = (channel: string, value: unknown): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
};

const blocked = (url: string): boolean => {
  if (!URL.canParse(url)) return true;
  const u = new URL(url);
  if (!['http:', 'https:', 'about:'].includes(u.protocol)) return true;
  return ['127.0.0.1', 'localhost'].includes(u.hostname) && u.port === String(PORT);
};

let nextId = Date.now();
const newId = (): string => `n${(nextId++).toString(36)}`;

const syncPanes = (): void => {
  const ids = leavesOf(doc, 'browser');
  for (const id of ids) {
    const leaf = doc.nodes[id] as LayoutNode & { kind: 'leaf' };
    panes.ensure(id, leaf.intent.target ?? 'about:blank');
  }
  panes.keepOnly(ids);
};

const apply = (action: LayoutAction): void => {
  const next = reduce(doc, action, newId);
  // 当てられなかったときも送り返す。画面はドラッグ中の仮の値を、木が届いたときに捨てる。
  if (next === doc) return send('layout', doc);
  doc = next;
  store.saveDoc(doc);
  if (action.type === 'close') store.prune(doc);
  syncPanes();
  send('layout', doc);
};

const panes = createPanes({
  get win() {
    if (!win) throw new Error('ウィンドウがまだありません');
    return win;
  },
  blocked,
  publish: (v) => send('pane:view', v),
  onUrl: (paneId, url) => {
    const leaf = doc.nodes[paneId];
    if (leaf?.kind === 'leaf' && leaf.intent.target !== url) apply({ type: 'intent', leaf: paneId, intent: { ...leaf.intent, target: url } });
  },
  onLeases: (rows) => link.setLeases(rows),
});

let serverStatus: ServerStatus | undefined;
const link = linkServer({
  base: SERVER,
  tokenFile: join(DATA_DIR, 'native-token'),
  onCall: (c) => panes.run(c.paneId, c.sessionId, c.method, c.params ?? {}),
  onStatus: (s) => {
    serverStatus = s;
    send('server', s);
  },
});

type SnapshotSession = { id: string; name: string; status: string; updatedAt: number; archived?: boolean };

const loadSessions = async (): Promise<SessionLite[]> => {
  try {
    const res = await fetch(`${SERVER}/api/snapshot`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const snap = (await res.json()) as { sessions: SnapshotSession[] };
    return snap.sessions
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, SESSION_LIMIT)
      .map((s) => ({ id: s.id, name: s.name, status: s.status }));
  } catch {
    return [];
  }
};

const registerIpc = (): void => {
  ipcMain.handle('boot', (): Boot => ({ doc, states: store.states(), serverBase: SERVER, startedAt: Date.now() }));
  ipcMain.on('dispatch', (_e, a: LayoutAction) => apply(a));
  ipcMain.on('state', (_e, leafId: string, version: number, value: unknown) => store.saveState(leafId, version, value));
  ipcMain.handle('sessions', loadSessions);
  ipcMain.on('ready', () => {
    metrics.startupMs = Math.round(performance.now());
    console.log(`startup ${metrics.startupMs}ms`);
    send('metrics', metrics);
    if (serverStatus) send('server', serverStatus);
    autoLend();
    if (process.env.SLICE_SHOT) setTimeout(() => void shot(process.env.SLICE_SHOT ?? ''), SHOT_DELAY_MS);
  });
  ipcMain.on('switch', (_e, ms: number) => {
    metrics.switchMs = Math.round(ms);
    console.log(`switch ${metrics.switchMs}ms`);
  });
  ipcMain.on('pane:place', (_e, id: string, r: Rect) => panes.place(id, r));
  ipcMain.handle('pane:freeze', (_e, id: string) => panes.freeze(id));
  ipcMain.on('pane:navigate', (_e, id: string, url: string) => panes.navigate(id, url));
  ipcMain.on('pane:history', (_e, id: string, op: 'back' | 'forward' | 'reload') => panes.history(id, op));
  ipcMain.on('pane:lend', (_e, id: string, sessionId: string, name: string, minutes: number) => panes.lend(id, sessionId, name, minutes));
  ipcMain.on('pane:revoke', (_e, id: string) => panes.revoke(id));
  ipcMain.on('pane:hello', (_e, id: string) => panes.republish(id));
};

/** 試すときだけ使う。SLICE_AUTOLEND=セッションの id:分 で、最初のペインを起動直後に貸す。 */
const autoLend = (): void => {
  const [sessionId, minutes] = (process.env.SLICE_AUTOLEND ?? '').split(':');
  const first = leavesOf(doc, 'browser')[0];
  if (sessionId && first) panes.lend(first, sessionId, sessionId, Number(minutes) || 5);
  // 窓やペインが隠れている間もエージェントが操作できるかを試す。
  if (process.env.SLICE_HIDE === 'minimize') win?.minimize();
  if (process.env.SLICE_HIDE === 'freeze' && first) void panes.freeze(first);
  // 画面の操作を試す。人間のクリックの代わりに、シェルの中でスクリプトを動かす。
  if (process.env.SLICE_EVAL && win) console.log(`content ${JSON.stringify(screen.dipToScreenRect(win, win.getContentBounds()))} scale ${screen.getDisplayMatching(win.getBounds()).scaleFactor}`);
  if (process.env.SLICE_EVAL) void win?.webContents.executeJavaScript(process.env.SLICE_EVAL).catch((e: Error) => console.error(e.message));
};

/** ビューと子ウィンドウを含めた画面そのものを撮る。capturePage はビューを含まない。 */
const shot = (file: string): Promise<void> => {
  if (!win) return Promise.resolve();
  const r = screen.dipToScreenRect(win, win.getBounds());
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
    if (process.env.SLICE_QUIT_AFTER_SHOT) app.quit();
    resolve();
  }));
};

const serveShell = (): void => {
  const root = __dirname;
  protocol.handle('app', (req) => {
    const path = normalize(join(root, decodeURIComponent(new URL(req.url).pathname)));
    if (!path.startsWith(root)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(path).toString());
  });
};

const createWindow = (): void => {
  const bounds = doc.windows[0]?.bounds;
  win = new BrowserWindow({
    ...bounds,
    show: false,
    title: 'Durun ネイティブ版（縦切り）',
    backgroundColor: '#3a6ea5',
    webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.setMenuBarVisibility(false);
  if (process.env.SLICE_SHOT || process.env.SLICE_EVAL) win.setAlwaysOnTop(true);
  win.webContents.on('console-message', (e) => console.log('[shell]', e.message));
  // シェル自身は app:// の外へ移らない。
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(SHELL_ORIGIN)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win?.show());
  win.on('close', () => {
    if (!win) return;
    const [w] = doc.windows;
    if (w) doc = { ...doc, windows: [{ ...w, bounds: win.getBounds() }, ...doc.windows.slice(1)] };
    store.saveDoc(doc);
  });
  win.on('closed', () => app.quit());
  syncPanes();
  void win.loadURL(`${SHELL_ORIGIN}/index.html`);
  setInterval(() => {
    const all = app.getAppMetrics();
    metrics.memoryMb = Math.round(all.reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024);
    metrics.processes = all.length;
    send('metrics', metrics);
  }, METRICS_MS);
};

void app.whenReady().then(() => {
  serveShell();
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());

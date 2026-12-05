import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, Notification, WebContentsView, app, ipcMain, screen, webContents } from 'electron';
import type { Metrics, OverlayAction, OverlayKind, Rect, SessionLite, TabsState } from './shared.ts';

// セッションのエージェントが Playwright でペインを操作する実演のため、CDP を開ける。
app.commandLine.appendSwitch('remote-debugging-port', '9333');
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
app.setAppUserModelId('dev.durun.native-mock');

const SNAPSHOT_URL = 'http://127.0.0.1:7337/api/snapshot';
const PARTITION = 'persist:mock-workspace';
const SCREENSHOT = process.argv.includes('--screenshot');
const METRICS = process.argv.includes('--metrics');
const METRICS_SETTLE_MS = 10000;
const METRICS_INTERVAL_MS = 2000;
const FETCH_TIMEOUT_MS = 1500;
const SESSION_LIMIT = 6;
const MESSAGE_LIMIT = 400;

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let startupMs = 0;

type Tab = { id: number; view: WebContentsView };
const tabs: Tab[] = [];
let activeId = -1;
let nextId = 1;
let paneRect: Rect = { x: 0, y: 0, width: 0, height: 0 };
let paneVisible = true;

const send = (channel: string, value?: unknown): void => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value);
};

const activeTab = (): Tab | undefined => tabs.find((t) => t.id === activeId);

const publishTabs = (): void => {
  const state: TabsState = {
    activeId,
    tabs: tabs.map(({ id, view }) => {
      const wc = view.webContents;
      return {
        id,
        title: wc.getTitle() || wc.getURL() || '新しいタブ',
        url: wc.getURL(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        loading: wc.isLoading(),
      };
    }),
  };
  send('browser:tabs', state);
};

const layoutViews = (): void => {
  for (const t of tabs) {
    const show = paneVisible && t.id === activeId;
    t.view.setVisible(show);
    if (show) t.view.setBounds(paneRect);
  }
};

const normalizeUrl = (input: string): string => {
  const s = input.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^(localhost|127\.|[\w-]+(\.[\w-]+)+)(:\d+)?(\/|$)/.test(s)) return `http${s.startsWith('localhost') || s.startsWith('127.') ? '' : 's'}://${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
};

const createTab = async (url = 'about:blank'): Promise<void> => {
  if (!mainWindow) return;
  const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true } });
  const id = nextId++;
  const wc = view.webContents;
  for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading'] as const) {
    wc.on(ev as 'did-navigate', publishTabs);
  }
  wc.setWindowOpenHandler(({ url: target }) => {
    void wc.loadURL(target);
    return { action: 'deny' };
  });
  mainWindow.contentView.addChildView(view);
  tabs.push({ id, view });
  activeId = id;
  layoutViews();
  publishTabs();
  try {
    await wc.loadURL(normalizeUrl(url));
  } catch {
    // 読み込みに失敗してもタブは残す。
  }
  publishTabs();
};

const closeTab = (id: number): void => {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0 || !mainWindow) return;
  const [t] = tabs.splice(i, 1);
  mainWindow.contentView.removeChildView(t.view);
  t.view.webContents.close();
  if (activeId === id) activeId = tabs[Math.max(0, i - 1)]?.id ?? -1;
  layoutViews();
  publishTabs();
};

const fakeSessions = (): SessionLite[] => [
  { id: 'fake-1', name: 'ダッシュボードのネイティブ化', status: 'working', messages: [{ role: 'user', text: 'Electron で最小のモックを作って' }, { role: 'assistant', text: 'WebContentsView でブラウザペインを作っています。' }] },
  { id: 'fake-2', name: 'CD 取り込みパイプライン', status: 'waiting', messages: [{ role: 'user', text: 'PR を作ってください' }, { role: 'assistant', text: 'マージしてよいか教えてください。' }] },
  { id: 'fake-3', name: 'movie-maker の UI', status: 'done', messages: [{ role: 'user', text: '情報量が足りない' }, { role: 'assistant', text: 'タイムラインに波形を足しました。' }] },
];

type SnapshotSession = { id: string; name: string; status: string; updatedAt: number; archived?: boolean; lastPrompt?: string; lastMessage?: string };

const loadSessions = async (): Promise<{ sessions: SessionLite[]; live: boolean }> => {
  try {
    const res = await fetch(SNAPSHOT_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const snap = (await res.json()) as { sessions: SnapshotSession[] };
    const sessions = snap.sessions
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, SESSION_LIMIT)
      .map((s): SessionLite => {
        const messages: SessionLite['messages'] = [];
        if (s.lastPrompt) messages.push({ role: 'user', text: s.lastPrompt.slice(0, MESSAGE_LIMIT) });
        if (s.lastMessage) messages.push({ role: 'assistant', text: s.lastMessage.slice(0, MESSAGE_LIMIT) });
        return { id: s.id, name: s.name, status: s.status, messages };
      });
    if (sessions.length > 0) return { sessions, live: true };
  } catch {
    // 読めなければ偽のセッションを出す。
  }
  return { sessions: fakeSessions(), live: false };
};

const ensureOverlay = (): BrowserWindow => {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
  const win = new BrowserWindow({
    parent: mainWindow ?? undefined,
    frame: false,
    transparent: true,
    hasShadow: false,
    show: false,
    resizable: false,
    skipTaskbar: true,
    focusable: true,
    webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true },
  });
  void win.loadFile(join(__dirname, 'index.html'), { query: { overlay: '1' } });
  overlayWindow = win;
  return win;
};

const syncOverlayBounds = (): void => {
  if (mainWindow && overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.setBounds(mainWindow.getContentBounds());
};

let overlayReady = false;
let pendingKind: OverlayKind | null = null;

const revealOverlay = (kind: OverlayKind): void => {
  const win = ensureOverlay();
  syncOverlayBounds();
  win.webContents.send('overlay:kind', kind);
  win.show();
};

const showOverlay = (kind: OverlayKind): void => {
  ensureOverlay();
  if (overlayReady) revealOverlay(kind);
  else pendingKind = kind;
};

const hideOverlay = (): void => {
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
  mainWindow?.focus();
};

const metricsNow = (): Metrics => {
  const all = app.getAppMetrics();
  const kb = all.reduce((sum, m) => sum + m.memory.workingSetSize, 0);
  return { startupMs, memoryMb: Math.round(kb / 1024), processes: all.length };
};

// workingSetSize は共有の DLL を各プロセスで重ねて数えるので、内訳は privateBytes でも出す。
const dumpMetrics = (): void => {
  const urls = new Map<number, string>();
  for (const wc of webContents.getAllWebContents()) urls.set(wc.getOSProcessId(), wc.getURL());
  const rows = app.getAppMetrics().map((m) => ({
    type: m.type,
    url: urls.get(m.pid) ?? '',
    workingSetMb: Math.round(m.memory.workingSetSize / 1024),
    privateMb: Math.round((m.memory.privateBytes ?? 0) / 1024),
  }));
  const out = join(process.env.CLAUDE_JOB_DIR ?? tmpdir(), 'tmp', 'metrics.json');
  writeFileSync(out, JSON.stringify(rows, null, 2));
  app.quit();
};

const registerIpc = (): void => {
  ipcMain.handle('sessions:get', loadSessions);
  ipcMain.handle('browser:newTab', (_e, url?: string) => createTab(url));
  ipcMain.handle('browser:capture', async () => {
    const wc = activeTab()?.view.webContents;
    if (!wc) return '';
    return (await wc.capturePage()).toDataURL();
  });
  ipcMain.on('browser:bounds', (_e, r: Rect) => {
    paneRect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    layoutViews();
  });
  ipcMain.on('browser:visible', (_e, v: boolean) => {
    paneVisible = v;
    layoutViews();
  });
  ipcMain.on('browser:select', (_e, id: number) => {
    activeId = id;
    layoutViews();
    publishTabs();
  });
  ipcMain.on('browser:close', (_e, id: number) => closeTab(id));
  ipcMain.on('browser:navigate', (_e, url: string) => void activeTab()?.view.webContents.loadURL(normalizeUrl(url)).catch(() => undefined));
  ipcMain.on('browser:back', () => activeTab()?.view.webContents.navigationHistory.goBack());
  ipcMain.on('browser:forward', () => activeTab()?.view.webContents.navigationHistory.goForward());
  ipcMain.on('browser:reload', () => activeTab()?.view.webContents.reload());
  ipcMain.on('overlay:ready', () => {
    overlayReady = true;
    if (pendingKind) revealOverlay(pendingKind);
    pendingKind = null;
  });
  ipcMain.on('overlay:show', (_e, kind: OverlayKind) => showOverlay(kind));
  ipcMain.on('overlay:hide', hideOverlay);
  ipcMain.on('overlay:action', (_e, a: OverlayAction) => {
    send('overlay:action', a);
    if (a === 'close' || a === 'ok' || a === 'cancel' || a === 'notify' || a === 'open-url') hideOverlay();
  });
  ipcMain.on('agent-busy', (_e, busy: boolean) => send('agent-busy', busy));
  ipcMain.on('notify', (_e, sessionId: string, name: string) => {
    const n = new Notification({ title: '回答待ち', body: `${name} が回答を待っています` });
    n.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      send('select-session', sessionId);
    });
    n.show();
  });
};

const outDir = (): string => {
  const dir = join(process.env.CLAUDE_JOB_DIR ?? tmpdir(), 'tmp');
  mkdirSync(dir, { recursive: true });
  return dir;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 子ウィンドウやビューを含めた画面そのものを撮る。capturePage はビューや子ウィンドウを含まない。 */
const screenCapture = (file: string): Promise<void> => {
  if (!mainWindow) return Promise.resolve();
  const r = screen.dipToScreenRect(mainWindow, mainWindow.getBounds());
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\' -Name W -Namespace N',
    '[N.W]::SetProcessDPIAware() | Out-Null',
    `$b = New-Object System.Drawing.Bitmap ${r.width}, ${r.height}`,
    '$g = [System.Drawing.Graphics]::FromImage($b)',
    `$g.CopyFromScreen(${r.x}, ${r.y}, 0, 0, $b.Size)`,
    `$b.Save('${file.replace(/\\/g, '/')}')`,
  ].join('; ');
  return new Promise((resolve) => execFile('powershell', ['-NoProfile', '-Command', script], () => resolve()));
};

const runScreenshots = async (): Promise<void> => {
  if (!mainWindow) return;
  const dir = outDir();
  const shot = async (name: string): Promise<void> => {
    await sleep(1200);
    const img = await mainWindow!.webContents.capturePage();
    writeFileSync(join(dir, `${name}.png`), img.toPNG());
    await screenCapture(join(dir, `${name}-screen.png`));
    console.log('shot', name);
  };
  await sleep(4000);
  await shot('base');
  for (const mode of ['A', 'B', 'C'] as const) {
    for (const open of ['menu', 'dialog'] as const) {
      send('debug', { mode, open });
      await shot(`${mode}-${open}`);
      send('debug', { mode, open: 'none' });
      await sleep(500);
    }
  }
  console.log('metrics', JSON.stringify(metricsNow()));
  app.quit();
};

const createWindow = (): void => {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: 'Durun Native Mock',
    backgroundColor: '#3a6ea5',
    webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on('console-message', (e) => console.log('[renderer]', e.message));
  if (SCREENSHOT) mainWindow.setAlwaysOnTop(true);
  mainWindow.once('ready-to-show', () => {
    startupMs = Math.round(performance.now());
    mainWindow?.show();
    send('metrics', metricsNow());
  });
  mainWindow.on('move', syncOverlayBounds);
  mainWindow.on('resize', syncOverlayBounds);
  mainWindow.on('closed', () => app.quit());
  void mainWindow.loadFile(join(__dirname, 'index.html')).then(async () => {
    ensureOverlay();
    await createTab('https://example.com');
    await createTab('http://127.0.0.1:7337/');
    selectFirst();
  });
  setInterval(() => send('metrics', metricsNow()), METRICS_INTERVAL_MS);
};

const selectFirst = (): void => {
  activeId = tabs[0]?.id ?? -1;
  layoutViews();
  publishTabs();
};

void app.whenReady().then(() => {
  registerIpc();
  createWindow();
  if (SCREENSHOT) void runScreenshots();
  if (METRICS) setTimeout(dumpMetrics, METRICS_SETTLE_MS);
});

app.on('window-all-closed', () => app.quit());

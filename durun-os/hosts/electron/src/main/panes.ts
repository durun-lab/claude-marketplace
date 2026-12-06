// ブラウザペイン。人間が貸したペインだけを、webContents.debugger でエージェントに操作させる。CDP のポートは開けない。
import { BrowserWindow, WebContentsView, type WebContents } from 'electron';
import type { Lease, PaneView, Rect } from '@durun-os/sdk';
import type { PaneReply } from '@durun-os/server/protocol';

const PARTITION = 'persist:agent-pane';
const CDP_VERSION = '1.3';
const LOAD_TIMEOUT_MS = 10_000;
const SNAPSHOT_LIMIT = 30_000;
const MINUTE_MS = 60_000;
const OFFSCREEN = -20_000;
/** 最小化した窓から預かるペインの置き場の大きさ。ペインの座標が収まればよい。 */
const PARKING_SIZE = 8_000;
/** エージェントに使わせる CDP のメソッド。クッキー、Storage、Runtime.evaluate は入れない。 */
const CDP_ALLOW = new Set(['Accessibility.getFullAXTree', 'DOM.getDocument', 'DOM.scrollIntoViewIfNeeded', 'DOM.getBoxModel', 'Input.dispatchMouseEvent', 'Input.insertText', 'Input.dispatchKeyEvent', 'Page.captureScreenshot']);
/** 名前が無ければ書き出さず、子を親の深さに上げる役割。 */
const FLAT_ROLES = new Set(['generic', 'none', 'LineBreak']);
/** 親の StaticText と同じ文字を、行ごとに割っただけのもの。 */
const SKIP_ROLES = new Set(['InlineTextBox']);

/** owner はペインを載せている OS の窓。葉が外の窓へ移ったら、その窓へ載せ替える。 */
type Pane = { id: string; view: WebContentsView; owner: BrowserWindow; /** 最小化で預けている間の、元の窓。 */ home?: BrowserWindow; /** 窓の外へ出して画像に替えている間。 */ frozen?: boolean; lease?: Lease; expiry?: NodeJS.Timeout; doing?: string };
export type LeaseRow = Lease & { paneId: string; url: string; title: string };
type AXNode = { nodeId: string; ignored?: boolean; role?: { value: string }; name?: { value: string }; value?: { value: unknown }; childIds?: string[]; backendDOMNodeId?: number };

type Options = {
  win: BrowserWindow;
  /** ペインから移らせないオリジン。ダッシュボードのサーバーとシェル自身。 */
  blocked: (url: string) => boolean;
  publish: (v: PaneView) => void;
  onUrl: (paneId: string, url: string) => void;
  onLeases: (rows: LeaseRow[]) => void;
  /** 画像に替えている間に、ペインの中身が変わったときの撮り直し。 */
  onImage: (paneId: string, dataUrl: string) => void;
};

export const normalizeUrl = (input: string): string => {
  const s = input.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^(localhost|127\.)/.test(s)) return `http://${s}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(s)) return `https://${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const waitLoaded = (wc: WebContents): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      wc.off('did-stop-loading', done);
      resolve();
    };
    const timer = setTimeout(done, LOAD_TIMEOUT_MS);
    wc.on('did-stop-loading', done);
  });

const formatTree = (nodes: AXNode[]): string => {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines: string[] = [];
  const walk = (n: AXNode, depth: number): void => {
    const role = n.role?.value ?? '';
    if (SKIP_ROLES.has(role)) return;
    const name = n.name?.value?.trim() ?? '';
    const flat = n.ignored || (FLAT_ROLES.has(role) && !name);
    if (!flat) {
      const value = n.value?.value !== undefined && n.value.value !== '' ? ` value=${JSON.stringify(String(n.value.value))}` : '';
      const ref = n.backendDOMNodeId && role !== 'StaticText' ? ` [ref=e${n.backendDOMNodeId}]` : '';
      lines.push(`${'  '.repeat(depth)}- ${role === 'StaticText' ? 'text' : role}${name ? ` ${JSON.stringify(name)}` : ''}${value}${ref}`);
    }
    for (const c of n.childIds ?? []) {
      const child = byId.get(c);
      if (child) walk(child, flat ? depth : depth + 1);
    }
  };
  if (nodes[0]) walk(nodes[0], 0);
  const text = lines.join('\n');
  return text.length > SNAPSHOT_LIMIT ? `${text.slice(0, SNAPSHOT_LIMIT)}\n…（${text.length - SNAPSHOT_LIMIT} 字を省いた）` : text;
};

const backendOf = (ref: unknown): number => {
  const n = Number(String(ref ?? '').replace(/^e/, ''));
  if (!Number.isInteger(n) || n <= 0) throw new Error('ref には pane_snapshot が返した e12 のような値を渡してください。');
  return n;
};

export const createPanes = (opts: Options) => {
  const panes = new Map<string, Pane>();

  const view = (p: Pane): PaneView => {
    const wc = p.view.webContents;
    return { paneId: p.id, url: wc.getURL(), title: wc.getTitle() || wc.getURL(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), loading: wc.isLoading(), lease: p.lease, agentDoing: p.doing };
  };
  const publish = (p: Pane): void => opts.publish(view(p));
  const publishLeases = (): void =>
    opts.onLeases([...panes.values()].flatMap((p) => (p.lease ? [{ ...p.lease, paneId: p.id, url: p.view.webContents.getURL(), title: p.view.webContents.getTitle() }] : [])));

  const cdp = async (p: Pane, method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    if (!CDP_ALLOW.has(method)) throw new Error(`${method} は許していません。`);
    return p.view.webContents.debugger.sendCommand(method, params);
  };

  const moveTo = (p: Pane, w: BrowserWindow): void => {
    if (!p.owner.isDestroyed()) p.owner.contentView.removeChildView(p.view);
    w.contentView.addChildView(p.view);
    p.owner = w;
    p.home = undefined;
  };

  // 窓を最小化すると中のペインは描画をやめ、スクリーンショットが返らない。窓の外の座標に置いた窓へ預けると、描画が続く。
  let parking: BrowserWindow | undefined;
  const parkingWindow = (): BrowserWindow => {
    if (parking && !parking.isDestroyed()) return parking;
    parking = new BrowserWindow({ x: OFFSCREEN, y: OFFSCREEN, width: PARKING_SIZE, height: PARKING_SIZE, show: false, frame: false, skipTaskbar: true, focusable: false, webPreferences: { backgroundThrottling: false } });
    parking.showInactive();
    return parking;
  };
  const park = (w: BrowserWindow): void => {
    for (const p of panes.values()) {
      if (p.owner !== w) continue;
      moveTo(p, parkingWindow());
      p.home = w;
    }
  };
  const unpark = (w: BrowserWindow): void => {
    for (const p of panes.values()) if (p.home === w && !w.isDestroyed()) moveTo(p, w);
  };
  const watched = new WeakSet<BrowserWindow>();
  const watchMinimize = (w: BrowserWindow): void => {
    if (watched.has(w)) return;
    watched.add(w);
    w.on('minimize', () => park(w));
    w.on('restore', () => unpark(w));
  };
  /** w へ載せる。外へ出した窓を含め、w が最小化中なら置き場へ預け、戻ったときに w へ返す。 */
  const adopt = (p: Pane, w: BrowserWindow): void => {
    watchMinimize(w);
    if (!w.isMinimized()) return moveTo(p, w);
    if (p.home === w) return;
    moveTo(p, parkingWindow());
    p.home = w;
  };

  /** 休ませて閉じたペイン。木に葉が残っている間は、syncPanes に作り直させない。 */
  const sleeping = new Set<string>();

  const ensure = (paneId: string, url: string): Pane | undefined => {
    if (sleeping.has(paneId)) return undefined;
    const found = panes.get(paneId);
    if (found) return found;
    const v = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    watchMinimize(opts.win);
    const p: Pane = { id: paneId, view: v, owner: opts.win };
    const wc = v.webContents;
    const guard = (e: Electron.Event, target: string): void => {
      if (opts.blocked(target)) e.preventDefault();
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.setWindowOpenHandler(({ url: target }) => {
      if (!opts.blocked(target)) void wc.loadURL(target);
      return { action: 'deny' };
    });
    for (const ev of ['page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) wc.on(ev as 'did-stop-loading', () => publish(p));
    wc.on('did-stop-loading', () => void refreshImage(p));
    wc.on('did-navigate', () => {
      opts.onUrl(paneId, wc.getURL());
      publish(p);
    });
    wc.on('did-navigate-in-page', () => publish(p));
    // ペインの上で押されたボタンはホストの画面に届かないので、ここで拾って持ち主の画面へ渡す。
    wc.on('input-event', (_e, ev) => {
      // 型定義の button は left・middle・right だけだが、実行時は back・forward も届く。
      const button = (ev as { button?: string }).button;
      if (ev.type === 'mouseUp' && (button === 'back' || button === 'forward') && !p.owner.isDestroyed()) p.owner.webContents.send('mouse:button', button, paneId);
    });
    v.setVisible(false);
    opts.win.contentView.addChildView(v);
    // 休みから開き直すのが最小化の間でも、描画が続くよう預ける。
    if (opts.win.isMinimized()) adopt(p, opts.win);
    panes.set(paneId, p);
    void wc.loadURL(normalizeUrl(url)).catch(() => undefined);
    return p;
  };

  const revoke = (paneId: string): void => {
    const p = panes.get(paneId);
    if (!p?.lease) return;
    clearTimeout(p.expiry);
    p.lease = undefined;
    p.doing = undefined;
    if (p.view.webContents.debugger.isAttached()) p.view.webContents.debugger.detach();
    publish(p);
    publishLeases();
  };

  const lend = (paneId: string, sessionId: string, sessionName: string, minutes: number): void => {
    const p = panes.get(paneId);
    if (!p) return;
    const dbg = p.view.webContents.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach(CDP_VERSION);
    } catch (e) {
      console.error('debugger を付けられません（開発者ツールを閉じてください）', e);
      return;
    }
    clearTimeout(p.expiry);
    p.lease = { sessionId, sessionName, expiresAt: Date.now() + minutes * MINUTE_MS };
    p.expiry = setTimeout(() => revoke(paneId), minutes * MINUTE_MS);
    publish(p);
    publishLeases();
  };

  const click = async (p: Pane, ref: unknown): Promise<void> => {
    const backendNodeId = backendOf(ref);
    await cdp(p, 'DOM.getDocument', { depth: 0 });
    await cdp(p, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
    const { model } = (await cdp(p, 'DOM.getBoxModel', { backendNodeId })) as { model: { content: number[] } };
    const q = model.content;
    const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4;
    const y = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4;
    await cdp(p, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp(p, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp(p, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };

  // 窓の外のペインは capturePage で撮れないので CDP で撮る。貸していないペインは、撮る間だけ debugger を付ける。
  const grab = async (p: Pane): Promise<string> => {
    const dbg = p.view.webContents.debugger;
    const own = !dbg.isAttached();
    try {
      if (own) dbg.attach(CDP_VERSION);
      const r = (await cdp(p, 'Page.captureScreenshot', { format: 'png' })) as { data: string };
      return `data:image/png;base64,${r.data}`;
    } catch {
      return '';
    } finally {
      if (own && dbg.isAttached()) dbg.detach();
    }
  };

  /** 画像に替えている間に読み込みや操作で中身が変わったら、画像も替える。 */
  const refreshImage = async (p: Pane): Promise<void> => {
    if (!p.frozen) return;
    const url = await grab(p);
    if (url && p.frozen) opts.onImage(p.id, url);
  };

  const header = (p: Pane): string => `URL: ${p.view.webContents.getURL()}\nタイトル: ${p.view.webContents.getTitle()}`;

  const methods: Record<string, (p: Pane, a: Record<string, unknown>) => Promise<PaneReply>> = {
    snapshot: async (p) => {
      const { nodes } = (await cdp(p, 'Accessibility.getFullAXTree')) as { nodes: AXNode[] };
      return { text: `${header(p)}\n\n${formatTree(nodes)}` };
    },
    navigate: async (p, a) => {
      const wc = p.view.webContents;
      const loaded = waitLoaded(wc);
      if (a.history === 'back') wc.navigationHistory.goBack();
      else if (a.history === 'forward') wc.navigationHistory.goForward();
      else if (a.history === 'reload') wc.reload();
      else if (typeof a.url === 'string') {
        const url = normalizeUrl(a.url);
        if (opts.blocked(url)) return { error: 'このアドレスはペインで開けません。' };
        void wc.loadURL(url).catch(() => undefined);
      } else return { error: 'url か history を渡してください。' };
      await loaded;
      return { text: header(p) };
    },
    click: async (p, a) => {
      const loaded = waitLoaded(p.view.webContents);
      await click(p, a.ref);
      // クリックで遷移したら読み込みを待つ。遷移しなければ少し待って返す。
      await Promise.race([loaded, sleep(800)]);
      return { text: `クリックした。\n${header(p)}` };
    },
    type: async (p, a) => {
      if (a.ref !== undefined) await click(p, a.ref);
      await cdp(p, 'Input.insertText', { text: String(a.text ?? '') });
      if (a.submit === true) {
        const loaded = waitLoaded(p.view.webContents);
        const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
        await cdp(p, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
        await cdp(p, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
        await Promise.race([loaded, sleep(800)]);
      }
      return { text: `入力した。\n${header(p)}` };
    },
    scroll: async (p, a) => {
      const b = p.view.getBounds();
      await cdp(p, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: b.width / 2, y: b.height / 2, deltaX: 0, deltaY: Number(a.dy ?? 0) });
      return { text: 'スクロールした。' };
    },
    // 画像に替えて隠している間も撮れるよう、隠したまま撮る。
    screenshot: async (p) => {
      const r = (await cdp(p, 'Page.captureScreenshot', { format: 'png' })) as { data: string };
      return { image: r.data };
    },
  };

  /** サーバーから届いたエージェントの呼び出し。貸し出しはサーバーでも確かめるが、権威はここなので、もう一度確かめる。 */
  const run = async (paneId: string, sessionId: string | undefined, method: string, params: Record<string, unknown>): Promise<PaneReply> => {
    const p = panes.get(paneId);
    const fn = methods[method];
    if (!p?.lease || p.lease.expiresAt <= Date.now() || (sessionId && p.lease.sessionId !== sessionId)) return { error: 'このペインは貸していないか、期限が切れました。' };
    if (!fn) return { error: `知らない操作です: ${method}` };
    p.doing = method;
    publish(p);
    try {
      return await fn(p, params);
    } catch (e) {
      return { error: (e as Error).message };
    } finally {
      p.doing = undefined;
      publish(p);
      void refreshImage(p);
    }
  };

  return {
    ensure,
    lend,
    revoke,
    run,
    /** from は置いてほしいと言ってきた画面の窓。今載せている窓と違えば、その窓へ載せ替える。 */
    place: (paneId: string, rect: Rect, from?: BrowserWindow | null): void => {
      const p = panes.get(paneId);
      if (!p) return;
      if (from && !from.isDestroyed() && from !== p.owner && from !== p.home) adopt(p, from);
      else if (from) watchMinimize(from);
      p.view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) });
      p.view.setVisible(true);
      p.frozen = false;
      publish(p);
    },
    /** 葉を手放した画面からの頼みは聞かない。葉が別の窓へ移った後に、前の窓がペインを隠さないため。 */
    freeze: async (paneId: string, from?: BrowserWindow | null): Promise<string> => {
      const p = panes.get(paneId);
      if (!p || (from && from !== p.owner && from !== p.home)) return '';
      const b = p.view.getBounds();
      // 窓の外にあるペインや大きさの無いペインを撮ると空の画像になる。そのときは前の画像を使ってもらう。
      const onScreen = p.view.getVisible() && b.x > OFFSCREEN && b.width > 1 && b.height > 1;
      const image = onScreen ? await p.view.webContents.capturePage() : undefined;
      const url = image && !image.isEmpty() ? image.toDataURL() : '';
      // 隠すと描画と入力の処理が止まり、貸したペインをエージェントが操作できない。見えたまま窓の外へ出す。
      p.view.setBounds({ ...b, x: OFFSCREEN, y: OFFSCREEN });
      p.frozen = true;
      return url;
    },
    navigate: (paneId: string, url: string): void => {
      const target = normalizeUrl(url);
      if (!opts.blocked(target)) void panes.get(paneId)?.view.webContents.loadURL(target).catch(() => undefined);
    },
    history: (paneId: string, op: 'back' | 'forward' | 'reload'): void => {
      const wc = panes.get(paneId)?.view.webContents;
      if (op === 'back') wc?.navigationHistory.goBack();
      else if (op === 'forward') wc?.navigationHistory.goForward();
      else wc?.reload();
    },
    /** 休ませる。ビューを閉じ、URL は葉の Intent が持つ。貸している間は閉じず、false を返す。 */
    suspend: (paneId: string): boolean => {
      const p = panes.get(paneId);
      if (!p) return true;
      if (p.lease) return false;
      if (!p.owner.isDestroyed()) p.owner.contentView.removeChildView(p.view);
      p.view.webContents.close();
      panes.delete(paneId);
      sleeping.add(paneId);
      return true;
    },
    /** 休んでいたペインを url から開き直す。開いていれば何もしない。 */
    resume: (paneId: string, url: string): void => {
      sleeping.delete(paneId);
      ensure(paneId, url);
    },
    /** 木から消えたペインを閉じる。 */
    keepOnly: (ids: string[]): void => {
      for (const id of sleeping) if (!ids.includes(id)) sleeping.delete(id);
      for (const [id, p] of panes) {
        if (ids.includes(id)) continue;
        revoke(id);
        if (!p.owner.isDestroyed()) p.owner.contentView.removeChildView(p.view);
        p.view.webContents.close();
        panes.delete(id);
      }
    },
    /** 閉じる窓に載っているペインを、ホストの窓の外れへ移しておく。窓を閉じてもペインの中身は消さない。 */
    release: (w: BrowserWindow): void => {
      for (const p of panes.values()) {
        if (p.owner !== w && p.home !== w) continue;
        moveTo(p, opts.win);
        p.view.setBounds({ ...p.view.getBounds(), x: OFFSCREEN, y: OFFSCREEN });
      }
    },
    republish: (paneId: string): void => {
      const p = panes.get(paneId);
      if (p) publish(p);
    },
  };
};

// シェル層。システム層の木の写しを購読して、XP の見た目で描くだけ。木を変えたいときはアクションをメインへ送る。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { AppModule } from '@durun-os/sdk';
import { activeWorkspace, type History, type LayoutAction, type LayoutDoc, leavesUnder, type Metrics, onSettings, pruneLeaves, registerApp, type ServerStatus, schedulePanes, setting, startBus, startPaneWatch, startSettings } from '@durun-os/system';
import { dispatch, keptRoots, markSwitch, onPreview, outerWin, restoreLock, rootOf, shellState, switchClock } from './ctx.ts';

const previewRef: { current: LayoutDoc | undefined } = { current: undefined };
import { onDocArrivedAfterDrop, setDragging, showTileHint } from './drag.ts';
import { MenuLayer } from './Menu.tsx';
import { onDocArrived } from './menus.ts';
import { Node } from './Node.tsx';
import { Taskbar } from './Taskbar.tsx';
import './style.css';

const editing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

/** 木の操作の近道。Windows の仮想デスクトップは Ctrl+Win+←→ だが、Win キーは OS が取るので Ctrl+Alt にする。 */
const shortcut = (e: KeyboardEvent): LayoutAction | undefined => {
  if (editing(e.target)) return undefined;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey && k === 'z') return { type: e.shiftKey ? 'redo' : 'undo' };
  if (e.ctrlKey && !e.altKey && k === 'y') return { type: 'redo' };
  if (!(e.ctrlKey && e.altKey)) return undefined;
  const doc = shellState.doc;
  const i = doc.workspaces.findIndex((w) => w.id === activeWorkspace(doc).id);
  const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
  const ws = doc.workspaces[to];
  if (!ws || to === i) return undefined;
  markSwitch();
  return { type: 'ws/switch', id: ws.id };
};

const Shell = () => {
  const [doc, setDoc] = useState<LayoutDoc>(shellState.boot.doc);
  const [history, setHistory] = useState<History>({ canUndo: false, canRedo: false });
  const [metrics, setMetrics] = useState<Metrics>({ memoryMb: 0, processes: 0 });
  const [server, setServer] = useState<ServerStatus | undefined>();
  const [preview, setPreviewState] = useState<LayoutDoc | undefined>();
  useEffect(() => {
    onPreview(setPreviewState);
    window.shell.onLayout((d, h) => {
      shellState.doc = d;
      if (shellState.view !== previewRef.current) shellState.view = d;
      setDoc(d);
      setHistory(h);
      onDocArrived(d);
      onDocArrivedAfterDrop();
    });
    window.shell.onMetrics(setMetrics);
    window.shell.onServer(setServer);
    window.shell.onState((leafId, version, value) => {
      shellState.boot.states[leafId] = { version, value };
    });
    window.shell.win.onHint(showTileHint);
    window.addEventListener('keydown', (e) => {
      const a = shortcut(e);
      if (!a) return;
      e.preventDefault();
      dispatch(a);
    });
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.ready()));
  }, []);
  useLayoutEffect(() => {
    // 描き終えてから、木から消えた葉を閉じる。ほかのデスクトップの葉は置き場で生かしておく（仮想デスクトップと同じ）。
    // 外へ出した窓の葉は、その窓の画面だけが生かす。
    pruneLeaves(leavesUnder(doc, keptRoots(doc)));
    schedulePanes();
    const t0 = switchClock.started;
    if (t0 === undefined) return;
    switchClock.started = undefined;
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.reportSwitch(performance.now() - t0)));
  }, [doc]);
  // ドラッグの間は、組み替えた後の木を描く。
  previewRef.current = preview;
  const view = preview ?? doc;
  useLayoutEffect(() => schedulePanes(), [view]);
  const ws = activeWorkspace(view);
  if (outerWin()) {
    // 外へ出した窓は 1 組のタイルだけを描く。見出しは中の窓の見出しが OS の窓の見出しを兼ねる。
    const root = rootOf(view);
    return (
      <div class="desktop outer">
        <main class="area">{root && <Node key={root} doc={view} id={root} />}</main>
        <MenuLayer />
      </div>
    );
  }
  return (
    <div class="desktop">
      <main class="area">
        <Node key={ws.id} doc={view} id={ws.rootId} />
      </main>
      <Taskbar doc={doc} history={history} metrics={metrics} server={server} />
      <MenuLayer />
    </div>
  );
};

/** シェルを起こす。どのアプリを載せるかは、ホストの画面の入口が決める。 */
export const startShell = async (list: AppModule[], root: HTMLElement): Promise<void> => {
  for (const a of list) registerApp(a);
  shellState.boot = await window.shell.boot();
  shellState.doc = shellState.boot.doc;
  shellState.view = shellState.doc;
  startSettings(shellState.boot.settings, list.map((a) => a.manifest));
  // スキンの見た目は data-skin を見る CSS が持つ。ここでは全部の窓の画面で属性を当てるだけにする。
  const applySkin = (): void => {
    document.documentElement.dataset.skin = String(setting('appearance.skin'));
  };
  applySkin();
  onSettings(applySkin);
  setDragging(false);
  restoreLock();
  startPaneWatch();
  startBus();
  render(<Shell />, root);
};

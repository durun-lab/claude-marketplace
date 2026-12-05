// シェル層。システム層の木の写しを購読して、XP の見た目で描くだけ。木を変えたいときはアクションをメインへ送る。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { AppModule } from '@durun-os/sdk';
import { activeWorkspace, type History, type LayoutAction, type LayoutDoc, leavesOf, type Metrics, pruneLeaves, registerApp, type ServerStatus, schedulePanes, startPaneWatch } from '@durun-os/system';
import { dispatch, markSwitch, restoreLock, shellState, switchClock } from './ctx.ts';
import { afterRender, setDragging } from './drag.ts';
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
  useEffect(() => {
    window.shell.onLayout((d, h) => {
      shellState.doc = d;
      setDoc(d);
      setHistory(h);
      onDocArrived(d);
    });
    window.shell.onMetrics(setMetrics);
    window.shell.onServer(setServer);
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
    pruneLeaves(leavesOf(doc));
    // ドラッグで持ち運んでいた葉を、描き直した後の場所へ入れる。
    afterRender();
    schedulePanes();
    const t0 = switchClock.started;
    if (t0 === undefined) return;
    switchClock.started = undefined;
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.reportSwitch(performance.now() - t0)));
  }, [doc]);
  const ws = activeWorkspace(doc);
  return (
    <div class="desktop">
      <main class="area">
        <Node key={ws.id} doc={doc} id={ws.rootId} />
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
  setDragging(false);
  restoreLock();
  startPaneWatch();
  render(<Shell />, root);
};

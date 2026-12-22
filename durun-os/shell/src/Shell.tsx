// シェル層。システム層の木の写しを購読して、XP の見た目で描くだけ。木を変えたいときはアクションをメインへ送る。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { AppModule } from '@durun-os/sdk';
import { activeWorkspace, configureLeaves, type History, type LayoutDoc, leavesUnder, type Metrics, imageUrl, onSettings, pruneLeaves, registerApp, registerSystemCommands, replacedLeaves, type ServerStatus, schedulePanes, setFailureView, setting, startAttention, startBindings, startBus, startLeafWatch, startPaneWatch, startSettings, syncLeafIntent } from '@durun-os/system';
import { startContextNames } from './contextNames.ts';
import { ConfirmLayer, startAgentConfirm } from './Confirm.tsx';
import { handleKey, startAgentCommands, startMouseNav } from './commands.ts';
import { startDevices } from './devices.ts';
import { leafFailureView } from './LeafFailure.tsx';
import { keptRoots, onPreview, outerWin, rootOf, shellState, switchClock } from './ctx.ts';

const previewRef: { current: LayoutDoc | undefined } = { current: undefined };
import { onDocArrivedAfterDrop, onOuterDrag, setDragging, showTileHint } from './drag.ts';
import { MenuLayer } from './Menu.tsx';
import { onDocArrived } from './menus.ts';
import { Node } from './Node.tsx';
import { Taskbar } from './Taskbar.tsx';
import './style.css';

const Shell = () => {
  const [doc, setDoc] = useState<LayoutDoc>(shellState.boot.doc);
  const [history, setHistory] = useState<History>({ canUndo: false, canRedo: false });
  const [metrics, setMetrics] = useState<Metrics>({ memoryMb: 0, processes: 0 });
  const [server, setServer] = useState<ServerStatus | undefined>();
  const [preview, setPreviewState] = useState<LayoutDoc | undefined>();
  useEffect(() => {
    onPreview(setPreviewState);
    window.shell.onLayout((d, h) => {
      // 別の画面でアプリを替えた葉がこの画面へ移ってきたとき、前のアプリの保存値で開かないように。
      for (const leaf of replacedLeaves(shellState.doc, d)) delete shellState.boot.states[leaf];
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
    window.shell.win.onOuterDrag(onOuterDrag);
    window.addEventListener('keydown', (e) => {
      if (handleKey(e)) e.preventDefault();
    });
    startMouseNav();
    startMouseNav();
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.ready()));
  }, []);
  useLayoutEffect(() => {
    // 描き終えてから、木から消えた葉を閉じる。ほかのデスクトップの葉は置き場で生かしておく（仮想デスクトップと同じ）。
    // 外へ出した窓の葉は、その窓の画面だけが生かす。
    const alive = leavesUnder(doc, keptRoots(doc));
    pruneLeaves(alive);
    // ホストが書き換えた Intent（ペインの URL）で、休んだ葉を開き直すため。
    for (const id of alive) {
      const n = doc.nodes[id];
      if (n?.kind === 'leaf') syncLeafIntent(id, n.intent);
    }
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
      <ConfirmLayer />
    </div>
  );
};

/** シェルを起こす。どのアプリを載せるかは、ホストの画面の入口が決める。 */
export const startShell = async (list: AppModule[], root: HTMLElement): Promise<void> => {
  registerSystemCommands();
  for (const a of list) registerApp(a);
  shellState.boot = await window.shell.boot();
  shellState.doc = shellState.boot.doc;
  shellState.view = shellState.doc;
  startSettings(shellState.boot.settings, list.map((a) => a.manifest));
  startBindings(shellState.boot.bindings);
  // スキンの見た目は data-skin を見る CSS が持つ。ここでは全部の窓の画面で属性を当てるだけにする。
  const applySkin = (): void => {
    const root = document.documentElement;
    root.dataset.skin = String(setting('appearance.skin'));
    const wallpaper = imageUrl('appearance.wallpaper');
    // 画像なしならスキンの既定の背景を使う。画像があるときだけ CSS が変数を読む。
    if (wallpaper) root.style.setProperty('--wallpaper', `url("${wallpaper}")`);
    else root.style.removeProperty('--wallpaper');
    root.dataset.wallpaper = wallpaper ? String(setting('appearance.wallpaperMode')) : '';
  };
  applySkin();
  onSettings(applySkin);
  setDragging(false);
  startPaneWatch();
  // 休ませるまでの待ちは設定の項目が持つ。試すときだけ、ホストが DURUN_OS_SUSPEND_AFTER で短くした値が勝つ。
  const applySuspendAfter = (): void => configureLeaves({ suspendAfterMs: shellState.boot.suspendAfterMs ?? Number(setting('windows.suspendAfterMinutes')) * 60_000 });
  applySuspendAfter();
  onSettings(applySuspendAfter);
  setFailureView(leafFailureView);
  startLeafWatch();
  startBus();
  startContextNames();
  startAttention();
  startAgentCommands();
  startAgentConfirm();
  startDevices();
  render(<Shell />, root);
};

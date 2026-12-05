// シェル層。システム層の木の写しを購読して、XP の見た目で描くだけ。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Boot, FreeProps, LayoutAction, LayoutDoc, LayoutNode, Metrics, Rect, ServerStatus, SplitProps } from '../shared.ts';
import { browserApp } from './apps/browser.tsx';
import { notesApp } from './apps/notes.tsx';
import { sessionChatApp } from './apps/sessionChat.ts';
import { appOf, apps, mountLeaf, registerApp, schedulePanes, startPaneWatch } from './system.ts';

registerApp(sessionChatApp);
registerApp(browserApp);
registerApp(notesApp);

const OPEN_OFFSET = 40;
const SERVER_LABEL: Record<ServerStatus['state'], string> = { connected: 'サーバー: 貸し出し可', 'no-token': 'サーバー: 貸し出しに未対応（トークン無し）', unsupported: 'サーバー: 貸し出しに未対応', offline: 'サーバー: 未接続' };

let boot: Boot;
const dispatch = (a: LayoutAction): void => window.shell.dispatch(a);
/** 葉の切り替えを押した時刻。木が届いて描き終えたら、かかった時間を測る。 */
let switchStarted: number | undefined;

const setDragging = (on: boolean): void => {
  document.body.dataset.dragging = on ? '1' : '0';
};

/**
 * ポインタを押してから離すまで、動いた量を渡し続ける。
 * ブラウザペインの上で離すと、離したことがシェルに届かないので、押した要素にポインタを捕まえさせる。
 * 捕まえ損ねても、ボタンが離れた状態の移動か、捕まえが外れたことで終える。
 */
const drag = (e: PointerEvent, move: (dx: number, dy: number) => void, done: (dx: number, dy: number) => void): void => {
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let last = { dx: 0, dy: 0 };
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // 押されていないポインタ（合成のイベント）は捕まえられない。下の buttons の確かめで終える。
  }
  setDragging(true);
  let ended = false;
  const finish = (): void => {
    if (ended) return;
    ended = true;
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', finish);
    el.removeEventListener('lostpointercapture', finish);
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    setDragging(false);
    done(last.dx, last.dy);
  };
  const onMove = (ev: PointerEvent): void => {
    if (ev.buttons === 0) return finish();
    last = { dx: ev.clientX - x0, dy: ev.clientY - y0 };
    move(last.dx, last.dy);
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', finish);
  el.addEventListener('lostpointercapture', finish);
};

const titleOf = (doc: LayoutDoc, id: string): string => {
  const n = doc.nodes[id];
  if (n?.kind === 'leaf') return appOf(n.app)?.manifest.title ?? n.app;
  return '作業場';
};

const LeafHost = ({ node }: { node: LayoutNode & { kind: 'leaf' } }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return undefined;
    const h = mountLeaf(ref.current, node.id, node.app, node.intent, boot, dispatch);
    return () => h.dispose();
  }, [node.id]);
  return <div class="leaf" ref={ref} />;
};

const Frame = ({ doc, parent, id, rect, z, top }: { doc: LayoutDoc; parent: string; id: string; rect: Rect; z: number; top: boolean }) => {
  const [live, setLive] = useState<Rect | undefined>();
  const r = live ?? rect;
  const move = (e: PointerEvent, resize: boolean): void => {
    const at = (dx: number, dy: number): Rect => (resize ? { ...rect, width: rect.width + dx, height: rect.height + dy } : { ...rect, x: rect.x + dx, y: rect.y + dy });
    drag(e, (dx, dy) => setLive(at(dx, dy)), (dx, dy) => {
      if (dx || dy) dispatch({ type: 'move', parent, child: id, rect: at(dx, dy) });
      else setLive(undefined);
    });
  };
  // 離したときに戻すと、メインから新しい木が届くまでの 1 コマ、元の位置に跳ねる。届いてから戻す。ドラッグ中に届いた木（手前に出したなど）では戻さない。
  useEffect(() => {
    if (document.body.dataset.dragging !== '1') setLive(undefined);
  }, [doc]);
  return (
    <section
      class={`frame${top ? ' top' : ''}`}
      style={{ left: r.x, top: r.y, width: r.width, height: r.height, zIndex: z }}
      onPointerDownCapture={() => {
        if (top) return;
        switchStarted = performance.now();
        dispatch({ type: 'raise', parent, child: id });
      }}
    >
      <header class="title" onPointerDown={(e) => move(e, false)}>
        <span>{titleOf(doc, id)}</span>
        <button type="button" class="tbtn close" title="閉じる" onPointerDown={(e) => e.stopPropagation()} onClick={() => dispatch({ type: 'close', parent, child: id })}>
          ×
        </button>
      </header>
      <div class="frame-body">
        <Node doc={doc} id={id} />
      </div>
      <div class="grip" onPointerDown={(e) => move(e, true)} />
    </section>
  );
};

const Free = ({ doc, node }: { doc: LayoutDoc; node: LayoutNode & { kind: 'container' } }) => {
  const props = node.props as FreeProps;
  const top = props.order.at(-1);
  return (
    <div class="free">
      {node.children.map((c) => (
        <Frame key={c} doc={doc} parent={node.id} id={c} rect={props.rects[c] as Rect} z={props.order.indexOf(c) + 1} top={c === top} />
      ))}
    </div>
  );
};

const Split = ({ doc, node }: { doc: LayoutDoc; node: LayoutNode & { kind: 'container' } }) => {
  const props = node.props as SplitProps;
  const [live, setLive] = useState<number[] | undefined>();
  const box = useRef<HTMLDivElement>(null);
  const ratios = live ?? props.ratios;
  const row = props.dir === 'row';
  const resize = (e: PointerEvent, i: number): void => {
    const size = row ? (box.current?.clientWidth ?? 1) : (box.current?.clientHeight ?? 1);
    const at = (dx: number, dy: number): number[] => {
      const d = (row ? dx : dy) / size;
      return props.ratios.map((r, j) => (j === i ? r + d : j === i + 1 ? r - d : r));
    };
    drag(e, (dx, dy) => setLive(at(dx, dy)), (dx, dy) => dispatch({ type: 'ratios', parent: node.id, ratios: at(dx, dy) }));
  };
  useEffect(() => {
    if (document.body.dataset.dragging !== '1') setLive(undefined);
  }, [doc]);
  return (
    <div class={`split ${props.dir}`} ref={box}>
      {node.children.flatMap((c, i) => [
        ...(i > 0 ? [<div key={`d${c}`} class="divider" onPointerDown={(e) => resize(e, i - 1)} />] : []),
        <div key={c} class="cell" style={{ flex: `${ratios[i]} 1 0` }}>
          <Node doc={doc} id={c} />
        </div>,
      ])}
    </div>
  );
};

const Node = ({ doc, id }: { doc: LayoutDoc; id: string }) => {
  const n = doc.nodes[id];
  if (!n) return null;
  if (n.kind === 'leaf') return <LeafHost node={n} />;
  return n.layout === 'free' ? <Free doc={doc} node={n} /> : <Split doc={doc} node={n} />;
};

const StartMenu = ({ rootId, onClose }: { rootId: string; onClose: () => void }) => (
  <div class="menu start-menu" role="menu">
    <div class="start-head">Durun</div>
    {apps().map((a) => (
      <button
        type="button"
        class="start-item"
        key={a.manifest.id}
        onClick={() => {
          const [width, height] = a.manifest.defaultSize;
          dispatch({ type: 'open', parent: rootId, app: a.manifest.id, intent: { action: 'view', type: a.manifest.id }, rect: { x: OPEN_OFFSET, y: OPEN_OFFSET, width, height } });
          onClose();
        }}
      >
        <span>{a.manifest.icon}</span> {a.manifest.title}
        {a.manifest.compat && <small>（互換）</small>}
      </button>
    ))}
  </div>
);

const Shell = () => {
  const [doc, setDoc] = useState(boot.doc);
  const [metrics, setMetrics] = useState<Metrics>({ memoryMb: 0, processes: 0 });
  const [server, setServer] = useState<ServerStatus | undefined>();
  const [start, setStart] = useState(false);
  useEffect(() => {
    window.shell.onLayout(setDoc);
    window.shell.onMetrics(setMetrics);
    window.shell.onServer(setServer);
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.ready()));
  }, []);
  useLayoutEffect(() => {
    schedulePanes();
    const t0 = switchStarted;
    if (t0 === undefined) return;
    switchStarted = undefined;
    requestAnimationFrame(() => requestAnimationFrame(() => window.shell.reportSwitch(performance.now() - t0)));
  }, [doc]);
  const rootId = doc.windows[0]?.rootId ?? '';
  return (
    <div class="desktop">
      <main class="area">
        <Node doc={doc} id={rootId} />
      </main>
      <footer class="taskbar">
        <button type="button" class={`start${start ? ' on' : ''}`} onClick={() => setStart(!start)}>
          スタート
        </button>
        <div class="tasks" />
        <div class="tray">
          <span class={`server ${server?.state ?? 'offline'}`}>{SERVER_LABEL[server?.state ?? 'offline']}</span>
          <span>起動 {metrics.startupMs ?? '—'}ms</span>
          <span>切替 {metrics.switchMs ?? '—'}ms</span>
          <span>
            {metrics.memoryMb}MB / {metrics.processes}
          </span>
        </div>
      </footer>
      {start && <StartMenu rootId={rootId} onClose={() => setStart(false)} />}
    </div>
  );
};

void window.shell.boot().then((b) => {
  boot = b;
  setDragging(false);
  startPaneWatch();
  const root = document.getElementById('root');
  if (root) render(<Shell />, root);
});

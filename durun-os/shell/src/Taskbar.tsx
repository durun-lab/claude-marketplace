// タスクバー。スタート、作業場の切り替え（仮想デスクトップ）、今の作業場の枠、トレイ。
import { useEffect, useState } from 'preact/hooks';
import { activeWorkspace, apps, type ContainerNode, type FreeProps, type History, type LayoutDoc, type Metrics, type ServerStatus } from '@durun-os/system';
import { dispatch, iconOf, isLocked, markSwitch, setLocked, titleOf } from './ctx.ts';
import { onContext, openMenu } from './Menu.tsx';
import { frameMenu, presetItems, workspaceMenu } from './menus.ts';

const SERVER_LABEL: Record<ServerStatus['state'], string> = { connected: 'サーバー: 貸し出し可', 'no-token': 'サーバー: トークン無し', unsupported: 'サーバー: 貸し出しに未対応', offline: 'サーバー: 未接続' };
const OPEN_OFFSET = 40;

const StartMenu = ({ doc, onClose }: { doc: LayoutDoc; onClose: () => void }) => {
  const ws = activeWorkspace(doc);
  const root = doc.nodes[ws.rootId] as ContainerNode;
  return (
    <div class="menu start-menu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
      <div class="start-head">Durun — {ws.name}</div>
      {apps().map((a) => (
        <button
          type="button"
          class="start-item"
          key={a.manifest.id}
          onClick={() => {
            const [width, height] = a.manifest.defaultSize;
            const n = root.children.length;
            const to = root.layout === 'free' ? { kind: 'float' as const, parent: root.id, rect: { x: OPEN_OFFSET + n * 24, y: OPEN_OFFSET + n * 24, width, height } } : { kind: 'append' as const, parent: root.id };
            dispatch({ type: 'open', app: a.manifest.id, intent: { action: 'view', type: a.manifest.id }, to });
            onClose();
          }}
        >
          <span>{a.manifest.icon}</span> {a.manifest.title}
          {a.manifest.compat && <small>（互換）</small>}
        </button>
      ))}
    </div>
  );
};

const Pager = ({ doc }: { doc: LayoutDoc }) => {
  const active = activeWorkspace(doc).id;
  const [editing, setEditing] = useState<string | undefined>();
  const rename = (id: string, name: string): void => {
    setEditing(undefined);
    dispatch({ type: 'ws/rename', id, name });
  };
  return (
    <div class="pager">
      {doc.workspaces.map((w, i) =>
        editing === w.id ? (
          <input
            key={w.id}
            class="ws-edit"
            ref={(el) => el?.focus()}
            defaultValue={w.name}
            onKeyDown={(e) => {
              if (e.key === 'Enter') rename(w.id, e.currentTarget.value);
              if (e.key === 'Escape') setEditing(undefined);
            }}
            onBlur={(e) => rename(w.id, e.currentTarget.value)}
          />
        ) : (
          <button
            type="button"
            key={w.id}
            class={`ws${w.id === active ? ' on' : ''}`}
            data-drop="ws"
            data-ws={w.id}
            title={`Ctrl+Alt+${i + 1}。ダブルクリックで名前を変える。葉の見出しをここへ落とすと送れる`}
            onClick={() => {
              if (w.id === active) return;
              markSwitch();
              dispatch({ type: 'ws/switch', id: w.id });
            }}
            onDblClick={() => setEditing(w.id)}
            onContextMenu={onContext(() => workspaceMenu(doc, w.id, () => setEditing(w.id)))}
          >
            {w.name}
          </button>
        ),
      )}
      <button
        type="button"
        class="ws ws-add"
        title="作業場を足す"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(r.left, r.top, presetItems(doc));
        }}
      >
        +
      </button>
    </div>
  );
};

/** 今の作業場の根が自由配置なら、枠ごとのボタンを出す。押すと XP と同じく、手前に出す・最小化・戻すを切り替える。 */
const Tasks = ({ doc }: { doc: LayoutDoc }) => {
  const root = doc.nodes[activeWorkspace(doc).rootId];
  if (root?.kind !== 'container' || root.layout !== 'free') return <div class="tasks" />;
  const props = root.props as FreeProps;
  const shown = props.order.filter((c) => !props.minimized?.includes(c));
  const top = shown.at(-1);
  return (
    <div class="tasks">
      {root.children.map((c) => {
        const min = props.minimized?.includes(c);
        return (
          <button
            type="button"
            key={c}
            class={`task${c === top ? ' on' : ''}${min ? ' min' : ''}`}
            onClick={() => {
              markSwitch();
              if (c === top) dispatch({ type: 'minimize', parent: root.id, child: c, on: true });
              else dispatch({ type: 'raise', parent: root.id, child: c });
            }}
            onContextMenu={onContext(() => frameMenu(doc, root, c))}
          >
            {iconOf(doc, c)} {titleOf(doc, c)}
          </button>
        );
      })}
    </div>
  );
};

type TaskbarProps = { doc: LayoutDoc; history: History; metrics: Metrics; server?: ServerStatus };

export const Taskbar = ({ doc, history, metrics, server }: TaskbarProps) => {
  const [start, setStart] = useState(false);
  const [locked, setLockedState] = useState(isLocked());
  // 外を押したら閉じる。全面を覆う幕を敷くと、ブラウザペインが全部画像に替わるので使わない。
  useEffect(() => {
    if (!start) return undefined;
    const close = (): void => setStart(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [start]);
  return (
    <>
      <footer class="taskbar">
        <button type="button" class={`start${start ? ' on' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setStart(!start)}>
          スタート
        </button>
        <Pager doc={doc} />
        <Tasks doc={doc} />
        <div class="tray">
          <button type="button" class="tray-btn" title="元に戻す（Ctrl+Z）" disabled={!history.canUndo} onClick={() => dispatch({ type: 'undo' })}>
            ↶
          </button>
          <button type="button" class="tray-btn" title="やり直す（Ctrl+Y）" disabled={!history.canRedo} onClick={() => dispatch({ type: 'redo' })}>
            ↷
          </button>
          <button
            type="button"
            class={`tray-btn${locked ? ' on' : ''}`}
            title={locked ? '配置の固定を外す' : '配置を固定する（見出しを隠し、ドラッグで動かさない）'}
            onClick={() => {
              setLocked(!locked);
              setLockedState(!locked);
            }}
          >
            {locked ? '🔒' : '🔓'}
          </button>
          <span class={`server ${server?.state ?? 'offline'}`}>{SERVER_LABEL[server?.state ?? 'offline']}</span>
          <span>起動 {metrics.startupMs ?? '—'}ms</span>
          <span>切替 {metrics.switchMs ?? '—'}ms</span>
          <span>
            {metrics.memoryMb}MB / {metrics.processes}
          </span>
        </div>
      </footer>
      {start && <StartMenu doc={doc} onClose={() => setStart(false)} />}
    </>
  );
};

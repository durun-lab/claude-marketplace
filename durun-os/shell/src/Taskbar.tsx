// タスクバー。スタート、デスクトップの切り替え（仮想デスクトップ）、今のデスクトップの枠、トレイ。
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { StartButton, TaskButton, Taskbar as TaskbarBar, Tray } from '@durun-os/sdk';
import { activeWorkspace, flashBeyond, type FreeProps, type History, type LayoutDoc, markUnder, type Metrics, type ServerStatus, taskOrder, windowContext } from '@durun-os/system';
import { AttentionCount, MarkIcon, markTitle, useMarks } from './attention.tsx';
import { useContextNames } from './contextNames.ts';
import { dispatch, iconOf, markSwitch, titleOf, useSetting } from './ctx.ts';
import { onContext, openMenu } from './Menu.tsx';
import { run } from './commands.ts';
import { frameMenu, workspaceMenu } from './menus.ts';
import { StartPanel } from './StartPanel.tsx';
import { UsageTray } from './UsageTray.tsx';

const SERVER_LABEL: Record<ServerStatus['state'], string> = { connected: 'サーバー: 貸し出し可', 'no-token': 'サーバー: トークン無し', unsupported: 'サーバー: 貸し出しに未対応', offline: 'サーバー: 未接続' };
const MINUTE_MS = 60_000;

/** トレイの時計。分が変わる時刻に合わせて描き直す。 */
const Clock = () => {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setTimeout(() => setNow(new Date()), MINUTE_MS - (now.getTime() % MINUTE_MS));
    return () => clearTimeout(t);
  }, [now]);
  return <span class="clock">{now.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' })}</span>;
};

const Pager = ({ doc }: { doc: LayoutDoc }) => {
  const active = activeWorkspace(doc).id;
  const marks = useMarks();
  const flash = useSetting('notify.flash') !== false;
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
            class="ui-input ws-edit"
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
            class={`ui-task ws${w.id === active ? ' is-active on' : ''}${flash && w.id !== active && markUnder(doc, w.rootId, marks)?.alert ? ' is-flashing' : ''}`}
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
        class="ui-task ws ws-add"
        title="デスクトップを足す"
        onClick={() => {
          run('desktop.add');
        }}
      >
        +
      </button>
    </div>
  );
};

/**
 * 帯の段送り。手前の窓のボタンが隠れた段にあると、どれが手前か分からないので、その段まで送る。
 * ボタンの段は、手前の窓・並び・帯の幅のどれが変わっても移るので、そのたびに送り直す。
 * 返す値は、隠れた段に点滅しているボタンがある向きのクラス名。
 */
const useTaskRows = (bar: RefObject<HTMLDivElement>, top: string | undefined, order: string): string => {
  const [beyond, setBeyond] = useState('');
  const look = (): void => {
    const el = bar.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const tasks = [...el.children].map((b) => {
      const r = b.getBoundingClientRect();
      return { top: r.top - box.top, bottom: r.bottom - box.top, flashing: b.classList.contains('is-flashing') };
    });
    const { up, down } = flashBeyond(tasks, box.height);
    setBeyond(`${up ? ' is-flash-up' : ''}${down ? ' is-flash-down' : ''}`);
  };
  useEffect(() => {
    const el = bar.current;
    if (!el) return undefined;
    const reveal = new ResizeObserver(() => el.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }));
    reveal.observe(el);
    el.addEventListener('scroll', look);
    return () => {
      reveal.disconnect();
      el.removeEventListener('scroll', look);
    };
  }, [top, order]);
  // 点滅の始まりと終わりは描き直しで届くので、描くたびに見る。
  useEffect(look);
  return beyond;
};

/**
 * 今のデスクトップの根が自由配置なら、枠ごとのボタンを出す。押すと XP と同じく、手前に出す・最小化・戻すを切り替える。
 * 同じコンテキストの窓はボタンを隣に寄せ、手前に出すときはまとめて出す（ステージマネージャの組）。
 */
const Tasks = ({ doc }: { doc: LayoutDoc }) => {
  const marks = useMarks();
  const names = useContextNames();
  const flash = useSetting('notify.flash') !== false;
  const root = doc.nodes[activeWorkspace(doc).rootId];
  const free = root?.kind === 'container' && root.layout === 'free' ? (root.props as FreeProps) : undefined;
  const top = free?.order.filter((c) => !free.minimized?.includes(c)).at(-1);
  const bar = useRef<HTMLDivElement>(null);
  const order = root?.kind === 'container' && free ? taskOrder(doc, root.children) : [];
  const beyond = useTaskRows(bar, top, order.join());
  if (root?.kind !== 'container' || !free) return <div class="tasks" />;
  return (
    <div class={`tasks${beyond}`} ref={bar} style={{ '--tasks': root.children.length }}>
      {order.map((c) => {
        const min = free.minimized?.includes(c);
        const mark = markUnder(doc, c, marks);
        return (
          <TaskButton
            key={c}
            active={c === top}
            flashing={flash && !!mark?.alert}
            icon={<MarkIcon icon={iconOf(doc, c)} mark={mark} />}
            label={titleOf(doc, c)}
            title={[names.get(windowContext(doc, c) ?? ''), min && '最小化しています', markTitle(mark)].filter(Boolean).join('・') || undefined}
            onClick={() => {
              markSwitch();
              if (c === top) dispatch({ type: 'minimize', parent: root.id, child: c, on: true });
              else dispatch({ type: 'raise', parent: root.id, child: c, group: true });
            }}
            onContextMenu={onContext(() => frameMenu(doc, root, c))}
          />
        );
      })}
    </div>
  );
};

type TaskbarProps = { doc: LayoutDoc; history: History; metrics: Metrics; server?: ServerStatus };

export const Taskbar = ({ doc, history, metrics, server }: TaskbarProps) => {
  const [start, setStart] = useState(false);
  // 外を押したら閉じる。全面を覆う幕を敷くと、ブラウザペインが全部画像に替わるので使わない。
  useEffect(() => {
    if (!start) return undefined;
    const close = (): void => setStart(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [start]);
  return (
    <>
      <TaskbarBar className="taskbar">
        <StartButton open={start} onClick={() => setStart(!start)} />
        <Pager doc={doc} />
        <Tasks doc={doc} />
        <Tray className="tray">
          <AttentionCount />
          <button type="button" class="tray-btn tray-history" title="元に戻す（Ctrl+Z）" disabled={!history.canUndo} onClick={() => dispatch({ type: 'undo' })}>
            ↶
          </button>
          <button type="button" class="tray-btn tray-history" title="やり直す（Ctrl+Y）" disabled={!history.canRedo} onClick={() => dispatch({ type: 'redo' })}>
            ↷
          </button>
          <span class={`server ${server?.state ?? 'offline'}`} role="img" title={SERVER_LABEL[server?.state ?? 'offline']} aria-label={SERVER_LABEL[server?.state ?? 'offline']} />
          <span class="tray-metric">起動 {metrics.startupMs ?? '—'}ms</span>
          <span class="tray-metric">切替 {metrics.switchMs ?? '—'}ms</span>
          <span class="tray-metric">
            {metrics.memoryMb}MB / {metrics.processes}
          </span>
          <UsageTray />
          <Clock />
        </Tray>
      </TaskbarBar>
      {start && <StartPanel doc={doc} onClose={() => setStart(false)} />}
    </>
  );
};

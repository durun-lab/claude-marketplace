// スタートメニューの中身。固定の項目、最近使ったアプリ、全アプリの子メニュー、場所と設定（コントロール パネルとデスクトップ）、終了。
import { StartMenu, type StartMenuItem } from '@durun-os/sdk';
import { activeWorkspace, apps, type ContainerNode, type LayoutDoc } from '@durun-os/system';
import { dispatch, markSwitch } from './ctx.ts';

const OPEN_OFFSET = 40;
const OFFSET_STEP = 24;
const PINNED = ['browser', 'session-chat', 'notes'];
const SETTINGS_APP = 'control-panel';
const RECENT_KEY = 'durun-os.start.recent';
const RECENT_MAX = 5;

const readRecent = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** 開いたアプリを先頭へ寄せて覚える。固定の項目は左の上に常にあるので、最近の段には出さない。 */
const remember = (id: string): void => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_MAX * 2)));
  } catch {
    // 保存できなくても、開く動作は止めない。
  }
};

export const StartPanel = ({ doc, onClose }: { doc: LayoutDoc; onClose: () => void }) => {
  const ws = activeWorkspace(doc);
  const root = doc.nodes[ws.rootId] as ContainerNode;
  const open = (app: string, size: readonly [number, number]): void => {
    const [width, height] = size;
    const n = root.children.length;
    const to = root.layout === 'free' ? { kind: 'float' as const, parent: root.id, rect: { x: OPEN_OFFSET + n * OFFSET_STEP, y: OPEN_OFFSET + n * OFFSET_STEP, width, height } } : { kind: 'append' as const, parent: root.id };
    dispatch({ type: 'open', app, intent: { action: 'view', type: app }, to });
    remember(app);
    onClose();
  };
  const all = apps();
  const item = (a: (typeof all)[number]): StartMenuItem => ({ id: a.manifest.id, label: a.manifest.title, icon: a.manifest.icon, onSelect: () => open(a.manifest.id, a.manifest.defaultSize) });
  const byId = (ids: string[]): StartMenuItem[] => ids.flatMap((id) => all.filter((a) => a.manifest.id === id).map(item));
  const settings = byId([SETTINGS_APP]);
  const desktops: StartMenuItem[] = doc.workspaces.map((w) => ({
    id: w.id,
    label: w.name,
    icon: '🖥️',
    checked: w.id === ws.id,
    onSelect: () => {
      if (w.id !== ws.id) {
        markSwitch();
        dispatch({ type: 'ws/switch', id: w.id });
      }
      onClose();
    },
  }));
  return (
    <div data-overlay>
      <StartMenu
        user="Durun"
        brand={['Durun', 'OS']}
        pinned={byId(PINNED)}
        recent={byId(readRecent().filter((id) => !PINNED.includes(id))).slice(0, RECENT_MAX)}
        programs={{ lead: 'すべての', label: 'プログラム', items: all.map(item) }}
        places={[settings, desktops].filter((g) => g.length > 0)}
        exit={{ label: '終了', onSelect: () => window.close() }}
      />
    </div>
  );
};

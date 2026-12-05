// 一覧・木・タブ。選んでいるものは呼び手が持ち、部品は描いて知らせるだけにする。
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export type ListItem = { id: string; label: ComponentChildren; icon?: ComponentChildren };

type ListBoxProps = { items: ListItem[]; selected?: string; onSelect?: (id: string) => void; height?: number };

export const ListBox = ({ items, selected, onSelect, height }: ListBoxProps) => (
  <div class="ui-list" role="listbox" tabIndex={0} style={height ? { height } : undefined}>
    {items.map((it) => (
      <div key={it.id} class="ui-list-item" role="option" aria-selected={it.id === selected} onPointerDown={() => onSelect?.(it.id)}>
        {it.icon}
        <span>{it.label}</span>
      </div>
    ))}
  </div>
);

export type TreeNode = { id: string; label: ComponentChildren; icon?: ComponentChildren; children?: TreeNode[] };

type TreeProps = { nodes: TreeNode[]; selected?: string; onSelect?: (id: string) => void; defaultExpanded?: string[]; height?: number };

/** 開いている枝は部品の中で持つ。選んでいる項目は呼び手が持つ。 */
export const Tree = ({ nodes, selected, onSelect, defaultExpanded = [], height }: TreeProps) => {
  const [open, setOpen] = useState(() => new Set(defaultExpanded));
  const toggle = (id: string): void => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const render = (list: TreeNode[]) =>
    list.map((n) => {
      const branch = Boolean(n.children?.length);
      const expanded = branch && open.has(n.id);
      return (
        <li key={n.id} role="treeitem" aria-expanded={branch ? expanded : undefined} aria-selected={n.id === selected}>
          <div class="ui-tree-row" onDblClick={() => branch && toggle(n.id)}>
            <button type="button" class={`ui-tree-toggle${branch ? '' : ' is-leaf'}`} tabIndex={-1} aria-label={expanded ? '閉じる' : '開く'} onClick={() => toggle(n.id)} />
            {n.icon}
            <span class={`ui-tree-label${n.id === selected ? ' is-selected' : ''}`} onPointerDown={() => onSelect?.(n.id)}>
              {n.label}
            </span>
          </div>
          {expanded && <ul role="group">{render(n.children ?? [])}</ul>}
        </li>
      );
    });
  return (
    <ul class="ui-tree" role="tree" tabIndex={0} style={height ? { height } : undefined}>
      {render(nodes)}
    </ul>
  );
};

export type TabItem = { id: string; label: ComponentChildren };

type TabsProps = { tabs: TabItem[]; active: string; onSelect?: (id: string) => void; children?: ComponentChildren };

/** XP のプロパティシートと同じ形。中身は選んでいるタブの分だけを呼び手が渡す。 */
export const Tabs = ({ tabs, active, onSelect, children }: TabsProps) => (
  <div class="ui-tabs">
    <div class="ui-tablist" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} type="button" class="ui-tab" role="tab" aria-selected={t.id === active} onClick={() => onSelect?.(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
    <div class="ui-tabpanel" role="tabpanel">
      {children}
    </div>
  </div>
);

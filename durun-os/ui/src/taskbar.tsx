// タスクバーの部品。並べ方と中身はシェルが決め、ここは見た目の単位だけを持つ。
import type { ComponentChildren } from 'preact';

type StartButtonProps = { label?: string; open?: boolean; onClick?: () => void };

export const StartButton = ({ label = 'スタート', open, onClick }: StartButtonProps) => (
  <button type="button" class={`ui-start${open ? ' is-open' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={onClick}>
    <span class="ui-start-logo" aria-hidden="true" />
    <span>{label}</span>
  </button>
);

type TaskButtonProps = {
  label: ComponentChildren;
  icon?: ComponentChildren;
  active?: boolean;
  title?: string;
  onClick?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
};

export const TaskButton = ({ label, icon, active, title, onClick, onContextMenu }: TaskButtonProps) => (
  <button type="button" class={`ui-task${active ? ' is-active' : ''}`} title={title} onClick={onClick} onContextMenu={(e) => onContextMenu?.(e)}>
    {icon !== undefined && <span>{icon}</span>}
    <span class="ui-task-label">{label}</span>
  </button>
);

export type StartMenuItem = { id: string; label: string; icon?: ComponentChildren; note?: string; onSelect?: () => void };

/** スタートメニュー。XP は青い見出しと下の帯、98 は左の縦の帯になる（スキンが描き分ける）。 */
export const StartMenu = ({ title, items }: { title: string; items: StartMenuItem[] }) => (
  <div class="ui-startmenu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
    <div class="ui-startmenu-head">{title}</div>
    <div class="ui-startmenu-list">
      {items.map((it) => (
        <button key={it.id} type="button" class="ui-startmenu-item" role="menuitem" onClick={it.onSelect}>
          <span class="ui-startmenu-icon">{it.icon}</span>
          <span>{it.label}</span>
          {it.note && <small>{it.note}</small>}
        </button>
      ))}
    </div>
    <div class="ui-startmenu-foot" />
  </div>
);

/** タスクバーの帯。呼び手の並べ方に合わせて className を足せる。 */
export const Taskbar = ({ children, className }: { children: ComponentChildren; className?: string }) => (
  <footer class={`ui-taskbar${className ? ` ${className}` : ''}`}>{children}</footer>
);

/** タスクバーの右端の領域（時計や小さなボタン）。 */
export const Tray = ({ children, className }: { children: ComponentChildren; className?: string }) => (
  <div class={`ui-tray${className ? ` ${className}` : ''}`}>{children}</div>
);

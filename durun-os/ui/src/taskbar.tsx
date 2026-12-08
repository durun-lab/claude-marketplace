// タスクバーの部品。並べ方と中身はシェルが決め、ここは見た目の単位だけを持つ。
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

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
  /** 人間に見てほしい窓。XP は橙、98 は反転の色で点滅し、見るまでその色で残る（FlashWindowEx と同じ）。 */
  flashing?: boolean;
  title?: string;
  onClick?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
};

export const TaskButton = ({ label, icon, active, flashing, title, onClick, onContextMenu }: TaskButtonProps) => (
  <button type="button" class={`ui-task${active ? ' is-active' : ''}${flashing ? ' is-flashing' : ''}`} title={title} onClick={onClick} onContextMenu={(e) => onContextMenu?.(e)}>
    {icon !== undefined && <span>{icon}</span>}
    <span class="ui-task-label">{label}</span>
  </button>
);

export type StartMenuItem = { id: string; label: string; icon?: ComponentChildren; checked?: boolean; onSelect?: () => void };

export type StartMenuProps = {
  /** 見出しの利用者名（XP）。 */
  user: string;
  /** 左の縦の帯の題字（98）。名前と、細く添える版の 2 つ。 */
  brand: [string, string];
  /** 左の列の上に固定する項目。 */
  pinned: StartMenuItem[];
  /** 左の列の、最近使った項目。 */
  recent: StartMenuItem[];
  /** 「すべてのプログラム ▶」と、押すと右に開く子メニュー。lead は XP だけが付ける前置き。 */
  programs: { lead: string; label: string; items: StartMenuItem[] };
  /** 右の列の、場所や設定の段。段どうしは区切り線で分ける。 */
  places: StartMenuItem[][];
  /** 下の帯の「終了」。 */
  exit?: { label: string; onSelect: () => void };
};

const Row = ({ it, big }: { it: StartMenuItem; big?: boolean }) => (
  <button type="button" class={`ui-startmenu-item${big ? ' is-big' : ''}${it.checked ? ' is-checked' : ''}`} role="menuitem" onClick={it.onSelect}>
    <span class="ui-startmenu-icon">{it.icon}</span>
    <span class="ui-startmenu-label">{it.label}</span>
  </button>
);

/**
 * スタートメニュー。XP は 2 列（左は白、右は薄い青）と青い見出し・下の帯、98 は左の縦の帯と 1 列になる（スキンが描き分ける）。
 * 子メニューは、行に乗せるか押すと開き、ほかの行に乗せると閉じる。
 */
export const StartMenu = ({ user, brand, pinned, recent, programs, places, exit }: StartMenuProps) => {
  const [sub, setSub] = useState(false);
  const close = (): void => setSub(false);
  return (
    <div class="ui-startmenu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
      <div class="ui-startmenu-head">
        <span class="ui-startmenu-brand">
          <b>{brand[0]}</b>
          <span>{brand[1]}</span>
        </span>
        <span class="ui-startmenu-avatar" aria-hidden="true" />
        <span class="ui-startmenu-user">{user}</span>
      </div>
      <div class="ui-startmenu-body">
      <div class="ui-startmenu-cols">
        <div class="ui-startmenu-left">
          {pinned.length > 0 && (
            <div class="ui-startmenu-group is-pinned" onPointerEnter={close}>
              {pinned.map((it) => (
                <Row key={it.id} it={it} big />
              ))}
            </div>
          )}
          {recent.length > 0 && (
            <div class="ui-startmenu-group is-recent" onPointerEnter={close}>
              {recent.map((it) => (
                <Row key={it.id} it={it} />
              ))}
            </div>
          )}
          <div class="ui-startmenu-fill" onPointerEnter={close} />
          <div class="ui-startmenu-group is-programs">
            <button type="button" class={`ui-startmenu-item is-programs${sub ? ' is-open' : ''}`} role="menuitem" aria-haspopup="menu" aria-expanded={sub} onPointerEnter={() => setSub(true)} onClick={() => setSub(!sub)}>
              <span class="ui-startmenu-label">
                <span class="ui-startmenu-lead">{programs.lead}</span>
                {programs.label}
              </span>
              <span class="ui-startmenu-arrow" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div class="ui-startmenu-right" onPointerEnter={close}>
          {places.map((g, i) => (
            <div key={i} class="ui-startmenu-group">
              {g.map((it) => (
                <Row key={it.id} it={it} />
              ))}
            </div>
          ))}
        </div>
      </div>
      {exit && (
        <div class="ui-startmenu-foot" onPointerEnter={close}>
          <button type="button" class="ui-startmenu-exit" role="menuitem" onClick={exit.onSelect}>
            <span class="ui-startmenu-exit-icon" aria-hidden="true" />
            <span>{exit.label}</span>
          </button>
        </div>
      )}
      </div>
      {sub && (
        <div class="ui-startmenu-sub" role="menu">
          {programs.items.map((it) => (
            <Row key={it.id} it={it} />
          ))}
        </div>
      )}
    </div>
  );
};

/** タスクバーの帯。呼び手の並べ方に合わせて className を足せる。 */
export const Taskbar = ({ children, className }: { children: ComponentChildren; className?: string }) => (
  <footer class={`ui-taskbar${className ? ` ${className}` : ''}`}>{children}</footer>
);

/** タスクバーの右端の領域（時計や小さなボタン）。 */
export const Tray = ({ children, className }: { children: ComponentChildren; className?: string }) => (
  <div class={`ui-tray${className ? ` ${className}` : ''}`}>{children}</div>
);

// 窓まわりの部品。見出し・見出しのボタン・ステータスバー・ダイアログ。
import type { ComponentChildren } from 'preact';
import { Button } from './controls.tsx';

export type TitleButtonKind = 'min' | 'max' | 'restore' | 'close' | 'help' | 'menu';

const LABEL: Record<TitleButtonKind, string> = { min: '最小化', max: '最大化', restore: '元に戻す', close: '閉じる', help: 'ヘルプ', menu: 'メニュー' };

type TitleButtonProps = { kind: TitleButtonKind; title?: string; onClick?: (e: MouseEvent) => void };

/** 見出しのボタン。絵はスキンが SVG で描くので、中に文字を置かない。 */
export const TitleButton = ({ kind, title, onClick }: TitleButtonProps) => (
  <button
    type="button"
    class="ui-tbtn"
    data-kind={kind}
    aria-label={title ?? LABEL[kind]}
    title={title ?? LABEL[kind]}
    onPointerDown={(e) => e.stopPropagation()}
    onClick={(e) => onClick?.(e)}
  />
);

export type TitleBarProps = {
  title: ComponentChildren;
  icon?: ComponentChildren;
  /** 小さい見出し（ペインやツールの窓）。 */
  small?: boolean;
  /** 窓の外で見出しだけを使うときに、奥の窓の色にする。 */
  inactive?: boolean;
  buttons?: ComponentChildren;
  onPointerDown?: (e: PointerEvent) => void;
  onDblClick?: (e: MouseEvent) => void;
  onContextMenu?: (e: MouseEvent) => void;
};

export const TitleBar = ({ title, icon, small, inactive, buttons, onPointerDown, onDblClick, onContextMenu }: TitleBarProps) => (
  <header
    class={`ui-titlebar${small ? ' is-small' : ''}${inactive ? ' is-inactive' : ''}`}
    onPointerDown={(e) => onPointerDown?.(e)}
    onDblClick={(e) => onDblClick?.(e)}
    onContextMenu={(e) => onContextMenu?.(e)}
  >
    {icon !== undefined && <span class="ui-title-icon">{icon}</span>}
    <span class="ui-title-text">{title}</span>
    {buttons && <span class="ui-title-buttons">{buttons}</span>}
  </header>
);

export type WindowProps = {
  title: ComponentChildren;
  icon?: ComponentChildren;
  active?: boolean;
  maximized?: boolean;
  /** 出す見出しのボタン。既定は最小化・最大化・閉じる。 */
  controls?: TitleButtonKind[];
  onControl?: (kind: TitleButtonKind) => void;
  menubar?: ComponentChildren;
  toolbar?: ComponentChildren;
  status?: ComponentChildren;
  children?: ComponentChildren;
  width?: number;
  height?: number;
};

/** 置き場所を持たない窓。見本やダイアログに使う。シェルの枠は動かす処理を持つので、見出しの部品だけを使う。 */
export const Window = ({ title, icon, active = true, maximized, controls = ['min', 'max', 'close'], onControl, menubar, toolbar, status, children, width, height }: WindowProps) => (
  <section class={`ui-window${active ? '' : ' is-inactive'}${maximized ? ' is-max' : ''}`} style={{ width, height }}>
    <TitleBar title={title} icon={icon} buttons={controls.map((k) => <TitleButton key={k} kind={k} onClick={() => onControl?.(k)} />)} />
    {menubar}
    {toolbar}
    <div class="ui-window-body">{children}</div>
    {status}
  </section>
);

export type StatusField = { text: ComponentChildren; fill?: boolean; width?: number };

export const StatusBar = ({ fields }: { fields: StatusField[] }) => (
  <div class="ui-statusbar">
    {fields.map((f, i) => (
      <span key={i} class={`ui-status-field${f.fill ? ' is-fill' : ''}`} style={f.width ? { width: f.width } : undefined}>
        {f.text}
      </span>
    ))}
  </div>
);

export type DialogButton = { label: string; primary?: boolean; onClick?: () => void };

export type DialogProps = { title: string; icon?: ComponentChildren; children?: ComponentChildren; buttons: DialogButton[]; onClose?: () => void; help?: boolean };

/** 決まった形のダイアログ。本文と、右下に並ぶボタン。 */
export const Dialog = ({ title, icon, children, buttons, onClose, help }: DialogProps) => (
  <div class="ui-dialog" role="dialog" aria-label={title}>
    <Window title={title} icon={icon} controls={help ? ['help', 'close'] : ['close']} onControl={(k) => k === 'close' && onClose?.()}>
      <div class="ui-dialog-body">
        {children}
        <div class="ui-dialog-buttons">
          {buttons.map((b) => (
            <Button key={b.label} primary={b.primary} onClick={b.onClick}>
              {b.label}
            </Button>
          ))}
        </div>
      </div>
    </Window>
  </div>
);

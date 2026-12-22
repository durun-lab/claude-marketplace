// メニューとツールバー。項目はデータで受け、描き方はスキンに任せる。
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';

export type MenuEntry =
  | { label: string; title?: string; onSelect?: () => void; checked?: boolean; radio?: boolean; disabled?: boolean; shortcut?: string; icon?: string; items?: MenuEntry[] }
  | 'sep';

type MenuListProps = {
  items: MenuEntry[];
  /** 子のメニューを開いている項目の番号。 */
  openIndex?: number;
  onPick?: (index: number) => void;
  onHover?: (index: number, el: HTMLElement) => void;
};

/** 縦に並ぶメニューの中身。置き場所（固定か、メニューバーの下か）は呼び手が決める。 */
export const MenuList = ({ items, openIndex, onPick, onHover }: MenuListProps) => (
  <div class="ui-menu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
    {items.map((it, i) =>
      it === 'sep' ? (
        <div key={`s${i}`} class="ui-menu-sep" role="separator" />
      ) : (
        <button
          type="button"
          key={it.label}
          class={`ui-menu-item${it.checked ? (it.radio ? ' is-radio' : ' is-checked') : ''}${openIndex === i ? ' is-open' : ''}`}
          role="menuitem"
          title={it.title}
          disabled={it.disabled}
          onPointerEnter={(e) => onHover?.(i, e.currentTarget as HTMLElement)}
          onClick={() => onPick?.(i)}
        >
          <span class="ui-menu-check">{!it.checked && it.icon}</span>
          <span class="ui-menu-label">{it.label}</span>
          {it.shortcut && <span class="ui-menu-key">{it.shortcut}</span>}
          {it.items && <span class="ui-menu-arrow" />}
        </button>
      ),
    )}
  </div>
);

export type MenuBarMenu = { label: string; items: MenuEntry[] };

/** 窓の上のメニューバー。1 つ開いている間は、マウスを横へ動かすと隣が開く（Windows と同じ）。 */
export const MenuBar = ({ menus }: { menus: MenuBarMenu[] }) => {
  const [open, setOpen] = useState<number | undefined>();
  useEffect(() => {
    if (open === undefined) return undefined;
    const close = (): void => setOpen(undefined);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div class="ui-menubar" role="menubar">
      {menus.map((m, i) => (
        <div key={m.label} class={`ui-menubar-item${open === i ? ' is-open' : ''}`} role="menuitem" onPointerDown={(e) => (e.stopPropagation(), setOpen(open === i ? undefined : i))} onPointerEnter={() => open !== undefined && setOpen(i)}>
          {m.label}
          {open === i && (
            <div class="ui-menubar-drop">
              <MenuList
                items={m.items}
                onPick={(j) => {
                  const it = m.items[j];
                  if (it === 'sep' || it?.disabled || it?.items) return;
                  setOpen(undefined);
                  it?.onSelect?.();
                }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

export type ToolItem = { id: string; label?: string; icon?: ComponentChildren; title?: string; on?: boolean; disabled?: boolean; onClick?: () => void } | 'sep';

export const Toolbar = ({ items }: { items: ToolItem[] }) => (
  <div class="ui-toolbar" role="toolbar">
    {items.map((t, i) =>
      t === 'sep' ? (
        <span key={`s${i}`} class="ui-tool-sep" />
      ) : (
        <button key={t.id} type="button" class={`ui-tool${t.on ? ' is-on' : ''}`} title={t.title ?? t.label} disabled={t.disabled} onClick={t.onClick}>
          {t.icon !== undefined && <span class="ui-tool-icon">{t.icon}</span>}
          {t.label && <span>{t.label}</span>}
        </button>
      ),
    )}
  </div>
);

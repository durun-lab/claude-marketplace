// 右クリックのメニュー。開いている間は 1 つだけ。入れ子は横に開く（XP のコンテキストメニュー）。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

export type MenuItem = { label: string; icon?: string; onSelect?: () => void; items?: MenuItem[]; checked?: boolean; disabled?: boolean } | 'sep';

type Open = { x: number; y: number; items: MenuItem[] };
let setOpen: ((o: Open | undefined) => void) | undefined;

export const openMenu = (x: number, y: number, items: MenuItem[]): void => setOpen?.({ x, y, items });
export const closeMenu = (): void => setOpen?.(undefined);

/** 右クリックで開くための受け手。 */
export const onContext = (build: (e: MouseEvent) => MenuItem[]) => (e: MouseEvent): void => {
  e.preventDefault();
  e.stopPropagation();
  openMenu(e.clientX, e.clientY, build(e));
};

const MARGIN = 4;

const List = ({ items, x, y, sub }: { items: MenuItem[]; x: number; y: number; sub?: boolean }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [openAt, setOpenAt] = useState<{ i: number; x: number; y: number } | undefined>();
  // 画面の外にはみ出したら内側へ寄せる。入れ子は右に入らなければ左へ開く。
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (r.right > innerWidth - MARGIN) nx = sub ? x - r.width - (el.parentElement?.getBoundingClientRect().width ?? 0) : innerWidth - r.width - MARGIN;
    if (r.bottom > innerHeight - MARGIN) ny = Math.max(MARGIN, innerHeight - r.height - MARGIN);
    if (nx !== pos.x || ny !== pos.y) setPos({ x: Math.max(MARGIN, nx), y: ny });
  }, [x, y]);
  return (
    <div class="menu ctx-menu" data-overlay ref={ref} style={{ left: pos.x, top: pos.y }} role="menu" onPointerDown={(e) => e.stopPropagation()}>
      {items.map((it, i) =>
        it === 'sep' ? (
          <div key={`s${i}`} class="menu-sep" />
        ) : (
          <button
            type="button"
            key={it.label}
            class={`menu-item${openAt?.i === i ? ' open' : ''}`}
            disabled={it.disabled}
            role="menuitem"
            onPointerEnter={(e) => {
              if (!it.items) return setOpenAt(undefined);
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setOpenAt({ i, x: r.right - 2, y: r.top - 3 });
            }}
            onClick={() => {
              if (it.items || it.disabled) return;
              closeMenu();
              it.onSelect?.();
            }}
          >
            <span class="menu-check">{it.checked ? '✓' : (it.icon ?? '')}</span>
            <span class="menu-label">{it.label}</span>
            {it.items && <span class="menu-arrow">▶</span>}
          </button>
        ),
      )}
      {openAt && (items[openAt.i] as Exclude<MenuItem, 'sep'>)?.items && <List items={(items[openAt.i] as { items: MenuItem[] }).items} x={openAt.x} y={openAt.y} sub />}
    </div>
  );
};

export const MenuLayer = () => {
  const [open, set] = useState<Open | undefined>();
  useEffect(() => {
    setOpen = set;
    const close = (): void => set(undefined);
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', close);
    };
  }, []);
  if (!open) return null;
  return <List key={`${open.x},${open.y}`} items={open.items} x={open.x} y={open.y} />;
};

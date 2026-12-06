// 右クリックのメニュー。開いている間は 1 つだけ。入れ子は横に開く（XP のコンテキストメニュー）。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type MenuEntry, MenuList } from '@durun-os/sdk';

export type MenuItem = MenuEntry;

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
    <div class="ctx-menu" data-overlay ref={ref} style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()}>
      <MenuList
        items={items}
        openIndex={openAt?.i}
        onHover={(i, el) => {
          const it = items[i];
          if (it === 'sep' || !it?.items) return setOpenAt(undefined);
          const r = el.getBoundingClientRect();
          setOpenAt({ i, x: r.right - 2, y: r.top - 3 });
        }}
        onPick={(i) => {
          const it = items[i];
          if (it === 'sep' || !it || it.items || it.disabled) return;
          closeMenu();
          it.onSelect?.();
        }}
      />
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

// 収まらない道具を、列の端の「»」から開くメニューへ回すツールバー（XP のツールバーの山形）。
import { type MenuEntry, MenuList, Toolbar, type ToolItem } from '@durun-os/sdk';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { fitCount } from './overflowModel.ts';

const MORE = 'more';

const menuEntry = (t: ToolItem): MenuEntry => (t === 'sep' ? t : { label: t.label ?? t.id, title: t.title, disabled: t.disabled, onSelect: t.onClick });

/** 区切り線は、項目の間にあるときだけ残す。 */
const trim = (items: ToolItem[]): ToolItem[] => items.slice(items[0] === 'sep' ? 1 : 0, items.at(-1) === 'sep' ? -1 : undefined);

/** 見えない写しに全部を並べて測り、入る数を返す。スキンや葉の幅が変わると測り直す。 */
const useFit = (total: number, always: boolean) => {
  const measure = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(total);
  const update = (): void => {
    const box = measure.current;
    const list = box?.firstElementChild;
    if (!box || !list) return;
    const children = [...list.children] as HTMLElement[];
    const more = children.pop();
    const padding = parseFloat(getComputedStyle(list).paddingRight);
    const ends = children.map((el) => el.offsetLeft + el.offsetWidth);
    setCount(fitCount(ends, box.clientWidth - padding, more?.offsetWidth ?? 0, always));
  };
  useLayoutEffect(update);
  useEffect(() => {
    const observer = new ResizeObserver(update);
    const list = measure.current?.firstElementChild;
    for (const el of [measure.current, ...(list?.children ?? [])]) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { measure, count };
};

/** menu は、列には並べず、いつもメニューの終わりに置く項目。 */
export const OverflowToolbar = ({ items, menu: fixed }: { items: ToolItem[]; menu: MenuEntry[] }) => {
  const { measure, count } = useFit(items.length, fixed.length > 0);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e: Event): void => void (root.current?.contains(e.target as Node) || setOpen(false));
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && setOpen(false));
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const rest = trim(items.slice(count));
  const more: ToolItem = { id: MORE, label: '»', title: 'ほかの操作', on: open, onClick: () => setOpen(!open) };
  const menu: MenuEntry[] = [...rest.map(menuEntry), ...(rest.length && fixed.length ? (['sep'] as const) : []), ...fixed];
  return (
    <div class="session-chat-tools" ref={root}>
      <div class="session-chat-tools-measure" ref={measure} aria-hidden="true" inert>
        <Toolbar items={[...items, { ...more, onClick: undefined }]} />
      </div>
      <Toolbar items={menu.length ? [...trim(items.slice(0, count)), more] : items} />
      {open && menu.length > 0 && (
        <div class="session-chat-tools-menu">
          <MenuList
            items={menu}
            onPick={(i) => {
              const it = menu[i];
              if (!it || it === 'sep' || it.disabled) return;
              setOpen(false);
              it.onSelect?.();
            }}
          />
        </div>
      )}
    </div>
  );
};

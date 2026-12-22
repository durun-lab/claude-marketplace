// 欄「リンク」。コンテキストに足した外の参照と担当を出し、押すと Intent で開く。
import { type Context, GroupBox, type Intent, ListBox } from '@durun-os/sdk';

type Props = { context: Context; titles: Map<string, string>; open: (intent: Intent) => void };

export const Links = ({ context, titles, open }: Props) => {
  const links = context.refs.filter((r) => r.kind === 'link');
  const items = links.map((r) => {
    const owner = r.owner ? (titles.get(r.owner) ?? r.owner) : '';
    return {
      id: r.id,
      icon: '🔗',
      label: (
        <>
          {r.title}
          {owner && <span class="context-link-meta" title={owner}>{owner}</span>}
        </>
      ),
    };
  });
  const select = (id: string): void => {
    const ref = links.find((r) => r.id === id);
    if (ref) open(ref.intent);
  };
  return (
    <GroupBox label="リンク">
      {items.length ? (
        <div class="context-links">
          <ListBox items={items} onSelect={select} />
        </div>
      ) : (
        <div class="context-empty">なし</div>
      )}
    </GroupBox>
  );
};

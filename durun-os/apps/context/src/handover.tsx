// 会話の引き継ぎの操作と、引き継ぎ済みの会話の列。
import { Button, type ContextMember, type Conversation } from '@durun-os/sdk';
import { type ConversationRow, handedOverRows } from './conversationsModel.ts';
import type { Ctx } from './index.tsx';
import { useAsk } from './state.tsx';

const HANDOVER_HELP = '会話に引き継ぎ書を書かせてから止め、新しい会話に同じ仕事を続けさせます。担当のタスクとリンクも移ります。';
const OPEN_HELP = '隣に開いて履歴を読みます。発言は送れません。';

export const HandoverButton = ({ ctx, row, fail }: { ctx: Ctx; row: ConversationRow; fail: (message: string) => void }) => {
  const { busy, ask } = useAsk(fail);
  return (
    <Button compact disabled={busy || row.noHandover !== undefined} title={row.noHandover ?? HANDOVER_HELP} onClick={() => void ask(async () => void (await ctx.host.contexts.handover(row.id)))}>
      引き継ぐ
    </Button>
  );
};

/** 会話の表の下に続ける。引き継ぎ済みの会話が無ければ何も出さない。 */
export const HandedOver = ({ ctx, members, list }: { ctx: Ctx; members: ContextMember[]; list: Conversation[] }) => {
  const rows = handedOverRows(members, list);
  if (!rows.length) return null;
  const open = (id: string): void => {
    const context = list.find((c) => c.id === id)?.context;
    ctx.host.open({ action: 'view', type: 'session-chat', target: id, ...(context ? { context } : {}) });
  };
  return (
    <tbody class="context-handed">
      <tr>
        <th scope="rowgroup" colSpan={4}>
          引き継ぎ済み
        </th>
      </tr>
      {rows.map((r) => (
        <tr key={r.id}>
          <td title={r.title}>{r.title}</td>
          <td colSpan={2} title="引き継いだ時刻">
            {r.at}
          </td>
          <td>
            <Button compact title={OPEN_HELP} onClick={() => open(r.id)}>
              開く
            </Button>
          </td>
        </tr>
      ))}
    </tbody>
  );
};

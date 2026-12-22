// 会話の欄。コンテキストに属する会話の題名、状態、残量を並べ、引き継ぎ済みの会話は下に分ける。残量は表示だけに使う。
import { useEffect, useState } from 'preact/hooks';
import { type ContextMember, type Conversation, GroupBox } from '@durun-os/sdk';
import { applyConversations, handedOverRows, rowsOf } from './conversationsModel.ts';
import { HandedOver, HandoverButton } from './handover.tsx';
import type { Ctx } from './index.tsx';

export const Conversations = ({ ctx, members, fail }: { ctx: Ctx; members: ContextMember[]; fail: (message: string) => void }) => {
  const { sessions } = ctx.host;
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => sessions.watch({ snapshot: setList, delta: (p) => setList((l) => applyConversations(l, p)) }), []);
  const rows = rowsOf(members, list);
  return (
    <div class="context-conversations">
      <GroupBox label="会話">
        {rows.length || handedOverRows(members, list).length ? (
          <div class="context-table-scroll">
            <table class="context-table">
              <thead>
                <tr>
                  <th scope="col">題名</th>
                  <th scope="col">状態</th>
                  <th scope="col">残量</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td title={r.title}>{r.title}</td>
                    <td>{r.state}</td>
                    <td title={r.remaining?.detail}>{r.remaining?.percent}</td>
                    <td>
                      <HandoverButton ctx={ctx} row={r} fail={fail} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <HandedOver ctx={ctx} members={members} list={list} />
            </table>
          </div>
        ) : (
          <div class="context-empty">なし</div>
        )}
      </GroupBox>
    </div>
  );
};

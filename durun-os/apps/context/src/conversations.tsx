// 会話の欄。コンテキストに属する会話の題名、状態、残量を並べる。残量は表示だけに使う。
import { useEffect, useState } from 'preact/hooks';
import { type ContextMember, type Conversation, GroupBox, type SessionsHost } from '@durun-os/sdk';
import { applyConversations, rowsOf } from './conversationsModel.ts';

export const Conversations = ({ sessions, members }: { sessions: SessionsHost; members: ContextMember[] }) => {
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => sessions.watch({ snapshot: setList, delta: (p) => setList((l) => applyConversations(l, p)) }), []);
  const rows = rowsOf(members, list);
  return (
    <div class="context-conversations">
      <GroupBox label="会話">
        {rows.length ? (
          <div class="context-table-scroll">
            <table class="context-table">
              <thead>
                <tr>
                  <th scope="col">題名</th>
                  <th scope="col">状態</th>
                  <th scope="col">残量</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td title={r.title}>{r.title}</td>
                    <td>{r.state}</td>
                    <td title={r.remaining?.detail}>{r.remaining?.percent}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div class="context-empty">なし</div>
        )}
      </GroupBox>
    </div>
  );
};

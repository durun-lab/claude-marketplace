// 人間の答えを待っているもの。許可の確認と質問を、届いた順に並べる。
import { type Conversation, PermissionAsk, useSettled } from '@durun-os/sdk';
import { permissionText } from '@durun-os/sdk/permission';
import { useState } from 'preact/hooks';
import { QuestionForm } from './ask.tsx';
import type { Sessions } from './hooks.ts';
import { whyNot } from './model.ts';
import { type Fail, guarded } from './panels.tsx';

/** order は、この欄と同じ枠に並ぶものの鍵。変わると行が動くので、しばらく「許す」を押せなくする。 */
type Props = { c: Conversation; order: string; sessions: Sessions; fail: Fail };

/** 答えは can.answer が真のときだけ出す。 */
export const PendingList = ({ c, order, sessions, fail }: Props) => {
  const settled = useSettled(order);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  if (c.pending.length === 0) return null;
  const no = whyNot(c, 'answer');
  const allow = (id: string, yes: boolean): void => {
    setBusy((s) => new Set(s).add(id));
    void guarded(fail, () => sessions.answer(c.id, id, { kind: 'permission', allow: yes })).then(() => setBusy((s) => new Set([...s].filter((x) => x !== id))));
  };
  return (
    <div class="session-chat-pending">
      {c.pending.map((p) =>
        p.kind === 'permission' ? (
          <PermissionAsk key={p.id} ask={{ tool: p.tool, ...permissionText(p.tool, p.input), no }} busy={busy.has(p.id)} settled={settled} onAnswer={(yes) => allow(p.id, yes)} />
        ) : (
          <QuestionForm key={p.id} id={p.id} questions={p.questions} disabled={no !== undefined} reason={no} onSubmit={(answers) => void guarded(fail, () => sessions.answer(c.id, p.id, { kind: 'question', answers }))} />
        ),
      )}
    </div>
  );
};

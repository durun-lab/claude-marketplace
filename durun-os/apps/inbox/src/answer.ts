// 許可の確認への答え。送っている間は同じ確認を押せなくし、断られた理由を覚える。
import type { ConversationId, SessionsControl } from '@durun-os/sdk';
import { useState } from 'preact/hooks';

/** title は、行が消えた後でもどの会話の話かを読めるように持つ。 */
export type Refused = { conversation: ConversationId; title: string; reason: string };

export const useAnswer = (sessions: Pick<SessionsControl, 'answer'>) => {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<Refused>();
  const answer = (at: Omit<Refused, 'reason'>, pendingId: string, allow: boolean): void => {
    setBusy((s) => new Set(s).add(pendingId));
    setRefused(undefined);
    sessions
      .answer(at.conversation, pendingId, { kind: 'permission', allow })
      .catch((e: Error) => setRefused({ ...at, reason: e.message }))
      .finally(() => setBusy((s) => new Set([...s].filter((id) => id !== pendingId))));
  };
  return { busy, refused, answer };
};

// 届かなかった送信。理由と本文を見せ、送り直すか消す。
import { Button, type Conversation, type Delivery } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { type FailedSend, failedOf, retryOf, senderLabel, whyNot } from './model.ts';

type RowProps = { d: FailedSend; from: string; busy: boolean; canSend: boolean; resend: () => void; toDraft: () => void; dismiss: () => void };

const Row = ({ d, from, busy, canSend, resend, toDraft, dismiss }: RowProps) => {
  const { text, files = [] } = d.failed;
  const retry = retryOf(d.failed);
  return (
    <div class="session-chat-heldrow">
      <div class="session-chat-heldtext">
        <div class="session-chat-who session-chat-heldfrom" title={from}>
          {from}
        </div>
        <div class="session-chat-error session-chat-failreason" title={d.reason}>
          {d.reason}
        </div>
        {files.length > 0 && <div class="session-chat-who">添付 {files.join('、')}（残っていないので、送り直すには付け直す）</div>}
        <div class="session-chat-text">{text}</div>
      </div>
      {retry === 'send' && (
        <Button compact disabled={busy || !canSend} title="同じ本文をもう一度送る" onClick={resend}>
          送り直す
        </Button>
      )}
      {retry === 'draft' && (
        <Button compact disabled={busy || !canSend} title="本文を送信欄に入れる。添付を付け直して送る" onClick={toDraft}>
          送信欄に入れる
        </Button>
      )}
      <Button compact disabled={busy} title="この送信の本文を消す" onClick={dismiss}>
        消す
      </Button>
    </div>
  );
};

type FailedListProps = { c: Conversation; all: Delivery[]; list: Conversation[]; sessions: Sessions; fill: (text: string) => void };

export const FailedList = ({ c, all, list, sessions, fill }: FailedListProps) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const failed = failedOf(all);
  if (!failed.length) return null;
  const run = (op: () => Promise<unknown>): void => {
    setBusy(true);
    setError('');
    op()
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const dismiss = (d: FailedSend): Promise<unknown> => sessions.cancelDelivery(c.id, d.clientId);
  // 送れたと分かってから消す。断られたときに本文を失わないため。
  const resend = async (d: FailedSend): Promise<unknown> => {
    const sent = await sessions.send(c.id, { clientId: crypto.randomUUID(), text: d.failed.text });
    if (sent.state === 'failed') throw new Error(sent.reason ?? '送れませんでした');
    return dismiss(d);
  };
  return (
    <details class="session-chat-held" open>
      <summary class="session-chat-heldhead">届かなかった送信（{failed.length}）</summary>
      {failed.map((d) => (
        <Row
          key={d.clientId}
          d={d}
          from={senderLabel(d.failed.sender, list)}
          busy={busy}
          canSend={whyNot(c, 'send') === undefined}
          resend={() => run(() => resend(d))}
          toDraft={() => (fill(d.failed.text), run(() => dismiss(d)))}
          dismiss={() => run(() => dismiss(d))}
        />
      ))}
      {error && <div class="session-chat-error">{error}</div>}
    </details>
  );
};

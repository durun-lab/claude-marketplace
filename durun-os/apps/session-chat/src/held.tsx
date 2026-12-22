// 届けるまで待たせている送信。送信欄の上に並べ、本文を直すか取り消す。
import { Button, type Conversation, type Delivery, TextArea } from '@durun-os/sdk';
import { useEffect, useRef, useState } from 'preact/hooks';
import { attachmentLabel } from './attachmentModel.ts';
import type { Sessions } from './hooks.ts';
import { applyDelivery, heldOf, type HeldDelivery, holdReasons, lostEdit, senderLabel } from './model.ts';

/** 会話の送信の今の状態。購読は外せないので、会話を替えたら前の会話の分は捨てる。 */
export const useDeliveries = (sessions: Sessions, id: string): Delivery[] => {
  const [all, setAll] = useState<Delivery[]>([]);
  const current = useRef(id);
  useEffect(() => {
    current.current = id;
    setAll([]);
    sessions.onDelivery(id, (d) => current.current === id && setAll((l) => applyDelivery(l, d)));
    return () => void (current.current = '');
  }, [id]);
  return all;
};

type RowProps = { d: HeldDelivery; from: string; busy: boolean; edit: () => void; cancel: () => void };

const Row = ({ d, from, busy, edit, cancel }: RowProps) => {
  const { can, text, files = [] } = d.unsent;
  return (
    <div class="session-chat-heldrow">
      <div class="session-chat-heldtext">
        <div class="session-chat-who session-chat-heldfrom" title={from}>
          {from}
        </div>
        {files.length > 0 && <div class="session-chat-who">添付 {files.map(attachmentLabel).join('、')}</div>}
        <div class="session-chat-text">{text}</div>
      </div>
      <Button compact disabled={busy || can.edit !== true} title={can.edit === true ? '待たせている本文を直す。待つ順番は変わらない' : can.edit.no} onClick={edit}>
        直す
      </Button>
      <Button compact disabled={busy || can.cancel !== true} title={can.cancel === true ? '届けずに取り消す' : can.cancel.no} onClick={cancel}>
        取り消す
      </Button>
    </div>
  );
};

type EditorProps = { text: string; setText: (v: string) => void; lost: string | undefined; busy: boolean; save: () => void; close: () => void; toDraft: () => void };

/** 直している間に待ちが済むと元の本文が届くので、書いた文を残して送信欄へ移せるようにする。 */
const Editor = ({ text, setText, lost, busy, save, close, toDraft }: EditorProps) => {
  const submit = lost ? toDraft : save;
  const ready = !busy && text.trim() !== '';
  return (
    <div class="session-chat-heldedit" onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && !e.isComposing && ready && submit()}>
      <TextArea value={text} onInput={setText} rows={3} disabled={busy} />
      <div class="session-chat-composer-row">
        <span class="session-chat-error">{lost}</span>
        <Button compact onClick={close} disabled={busy}>
          やめる
        </Button>
        <Button compact primary onClick={submit} disabled={!ready} title={lost ? '書いた文を送信欄に入れる' : '待たせている本文を置き換える（Ctrl+Enter）'}>
          {lost ? '送信欄に入れる' : '保存'}
        </Button>
      </div>
    </div>
  );
};

type HeldListProps = { c: Conversation; all: Delivery[]; list: Conversation[]; sessions: Sessions; fill: (text: string) => void };

export const HeldList = ({ c, all, list, sessions, fill }: HeldListProps) => {
  const [editing, setEditing] = useState<{ clientId: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const held = heldOf(all);
  if (!held.length && !editing) return null;
  const run = (op: () => Promise<unknown>, then?: () => void): void => {
    setBusy(true);
    setError('');
    op()
      .then(then, (e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const close = (): void => setEditing(undefined);
  const editor = editing && (
    <Editor
      key={editing.clientId}
      text={editing.text}
      setText={(text) => setEditing({ ...editing, text })}
      lost={lostEdit(all, editing.clientId)}
      busy={busy}
      save={() => run(() => sessions.editDelivery(c.id, editing.clientId, editing.text), close)}
      close={close}
      toDraft={() => (fill(editing.text), close())}
    />
  );
  return (
    <div class="session-chat-held">
      <div class="session-chat-heldhead">
        待たせている送信<span class="session-chat-reason">{holdReasons(held)}</span>
      </div>
      {held.map((d) =>
        d.clientId === editing?.clientId ? (
          editor
        ) : (
          <Row key={d.clientId} d={d} from={senderLabel(d.unsent.sender, list)} busy={busy} edit={() => setEditing({ clientId: d.clientId, text: d.unsent.text })} cancel={() => run(() => sessions.cancelDelivery(c.id, d.clientId))} />
        ),
      )}
      {editing && !held.some((d) => d.clientId === editing.clientId) && editor}
      {error && <div class="session-chat-error">{error}</div>}
    </div>
  );
};

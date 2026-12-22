// 送信欄。書きかけの本文と添付を持ち、送る。
import { type Attachment, Button, type Conversation, TextArea } from '@durun-os/sdk';
import { useRef, useState } from 'preact/hooks';
import { AttachButton, AttachmentList, pastedFiles } from './attach.tsx';
import { sizeOf, toAttachment } from './attachmentModel.ts';
import { type ChatStore, joinDraft } from './chatState.ts';
import { useCompletion } from './completion.tsx';
import type { Sessions } from './hooks.ts';
import { whyNot } from './model.ts';
import { ModelPicker } from './modelPicker.tsx';

const newClientId = (): string => crypto.randomUUID();

type Props = { c: Conversation; sessions: Sessions; store: ChatStore };

/** can.send が偽なら入力欄を出さず、理由だけを出す。書きかけは会話ごとに store に置き、ほかの会話を見て戻っても残す。 */
export const Composer = (props: Props) => {
  const no = whyNot(props.c, 'send');
  return no === undefined ? <Field {...props} /> : <div class="session-chat-nosend">{no}</div>;
};

/** 書きかけの読み書き。権威は store で、読み込みや送信が終わるまでに変わった分も失わない。 */
const useDraft = (store: ChatStore, id: string) => {
  const [, redraw] = useState(0);
  const put = (text: string, attachments?: Attachment[]): void => {
    store.setDraft(id, { text }, attachments);
    redraw((n) => n + 1);
  };
  const read = () => ({ text: store.draftOf(id).text, attachments: store.attachmentsOf(id) });
  return {
    ...read(),
    lost: store.lostOf(id),
    setText: (text: string): void => put(text),
    setAttachments: (next: Attachment[]): void => put(store.draftOf(id).text, next),
    take: () => {
      const taken = read();
      put('', []);
      return taken;
    },
    giveBack: (d: { text: string; attachments: Attachment[] }): void => put(joinDraft(d.text, store.draftOf(id).text), [...d.attachments, ...store.attachmentsOf(id)]),
  };
};

const Field = ({ c, sessions, store }: Props) => {
  const draft = useDraft(store, c.id);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const completion = useCompletion({ c, sessions, box, setText: draft.setText });
  const ready = draft.text.trim() !== '' || draft.attachments.length > 0;
  const send = (): void => {
    if (!ready) return;
    completion.close();
    setError('');
    // 送る間に次の文を書けるよう先に空け、断られたら書きかけの前に戻す。
    const { text, attachments } = draft.take();
    const failed = (reason: string): void => {
      draft.giveBack({ text, attachments });
      setError(reason);
    };
    sessions.send(c.id, { clientId: newClientId(), text, ...(attachments.length ? { attachments } : {}) }).then(
      (d) => d.state === 'failed' && failed(d.reason ?? '送れませんでした'),
      (e: Error) => failed(e.message),
    );
  };
  const attach = async (files: File[]): Promise<void> => {
    setError('');
    for (const f of files) {
      const used = (): number => store.attachmentsOf(c.id).reduce((n, a) => n + sizeOf(a), 0);
      const a = await toAttachment(f, used()).catch(() => ({ no: `${f.name} を読めませんでした` }));
      if ('no' in a) setError(a.no);
      else draft.setAttachments([...store.attachmentsOf(c.id), a]);
    }
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (completion.onKeyDown(e)) return;
    // 変換を確定する Enter では送らない。
    if (e.key === 'Enter' && e.ctrlKey && !e.isComposing) send();
  };
  const onPaste = (e: ClipboardEvent): void => {
    const files = pastedFiles(e);
    if (!files.length) return;
    e.preventDefault();
    void attach(files);
  };
  return (
    <div class="session-chat-composer" ref={box}>
      <AttachmentList attachments={draft.attachments} lost={draft.lost} onRemove={(i) => draft.setAttachments(draft.attachments.filter((_, k) => k !== i))} onForget={() => draft.setAttachments([])} />
      <div onKeyDown={onKeyDown} onKeyUp={completion.onKeyUp} onClick={completion.update} onFocusOut={completion.close} onPaste={onPaste} class="session-chat-input">
        <TextArea value={draft.text} onInput={(v) => (draft.setText(v), completion.update())} rows={3} placeholder="発言（Ctrl+Enter で送る、/ でコマンド）" />
        {completion.menu}
      </div>
      {error && <div class="session-chat-error">{error}</div>}
      <div class="session-chat-composer-row">
        <AttachButton onPick={(files) => void attach(files)} />
        <ModelPicker c={c} sessions={sessions} fail={setError} />
        <span class="session-chat-gap" />
        <Button primary onClick={send} disabled={!ready}>
          送る
        </Button>
      </div>
    </div>
  );
};

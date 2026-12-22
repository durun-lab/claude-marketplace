// 送信欄。書きかけの本文を持ち、送る。
import { Button, type Conversation, TextArea } from '@durun-os/sdk';
import { useRef, useState } from 'preact/hooks';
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

const Field = ({ c, sessions, store }: Props) => {
  const [text, show] = useState(store.draftOf(c.id).text);
  const setText = (next: string): void => {
    store.setDraft(c.id, { text: next });
    show(next);
  };
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const completion = useCompletion({ c, sessions, box, setText });
  const send = (): void => {
    if (!text.trim()) return;
    completion.close();
    setError('');
    // 送る間に次の文を書けるよう先に空け、断られたら書きかけの前に戻す。
    setText('');
    sessions.send(c.id, { clientId: newClientId(), text }).catch((e: Error) => {
      setText(joinDraft(text, store.draftOf(c.id).text));
      setError(e.message);
    });
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (completion.onKeyDown(e)) return;
    // 変換を確定する Enter では送らない。
    if (e.key === 'Enter' && e.ctrlKey && !e.isComposing) send();
  };
  return (
    <div class="session-chat-composer" ref={box}>
      <div onKeyDown={onKeyDown} onKeyUp={completion.onKeyUp} onClick={completion.update} onFocusOut={completion.close} class="session-chat-input">
        <TextArea value={text} onInput={(v) => (setText(v), completion.update())} rows={3} placeholder="発言（Ctrl+Enter で送る、/ でコマンド）" />
        {completion.menu}
      </div>
      <div class="session-chat-composer-row">
        <ModelPicker c={c} sessions={sessions} fail={setError} />
        <span class="session-chat-error">{error}</span>
        <Button primary onClick={send} disabled={!text.trim()}>
          送る
        </Button>
      </div>
    </div>
  );
};

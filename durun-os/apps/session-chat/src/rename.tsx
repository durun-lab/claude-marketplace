// 会話の題名と、その場での変更。付けた題名は会話の情報に置き、Claude Code の会話ログには書かない。
import { type Conversation, LinkButton, TextInput } from '@durun-os/sdk';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { reasonOf } from './model.ts';
import { TITLE_LABEL, titleChange, whyNotRename } from './placesModel.ts';

const Editor = ({ value, save, close }: { value: string; save: (text: string) => void; close: () => void }) => {
  const [text, setText] = useState(value);
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => el.current?.querySelector('input')?.select(), []);
  return (
    <span class="session-chat-rename" ref={el} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <TextInput value={text} onInput={setText} onEnter={() => save(text)} />
      <LinkButton onClick={() => save(text)}>保存</LinkButton>
      <LinkButton onClick={close}>やめる</LinkButton>
    </span>
  );
};

export const Title = ({ c, sessions, fail }: { c: Conversation; sessions: Sessions; fail: (message: string) => void }) => {
  const [editing, setEditing] = useState(false);
  const no = whyNotRename(c);
  if (!editing) {
    return (
      <>
        <span class="session-chat-title" title={c.title}>
          {c.title}
        </span>
        <span title={no ?? '題名を変える。空にすると Claude Code が付けた題名に戻る'}>
          <LinkButton disabled={no !== undefined} onClick={() => setEditing(true)}>
            題名の変更
          </LinkButton>
        </span>
      </>
    );
  }
  const close = (): void => setEditing(false);
  const save = (text: string): void => {
    const next = titleChange(c, text);
    close();
    if (next.save) sessions.label(c.id, TITLE_LABEL, next.value).catch((e: Error) => fail(reasonOf(e)));
  };
  return <Editor value={c.title} save={save} close={close} />;
};

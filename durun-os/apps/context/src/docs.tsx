// 欄「資料」。押すと葉を開く。「整理」の間は、題名の変更・並べ替え・隠すを行ごとに出す。
import { useState } from 'preact/hooks';
import { Checkbox, type Context, type ContextDocChange, type ContextRef, GroupBox, LinkButton, ListBox, TextInput } from '@durun-os/sdk';
import type { Ctx } from './index.tsx';
import { docsOf } from './model.ts';

type Change = (ref: string, change: ContextDocChange) => Promise<boolean>;

const Rename = ({ doc, change, close }: { doc: ContextRef; change: Change; close: () => void }) => {
  const [title, setTitle] = useState(doc.title);
  // 断られたら欄を残し、書いた題名を直せるようにする。
  const save = (): void => {
    if (title.trim() === doc.title) return close();
    void change(doc.id, { title }).then((ok) => ok && close());
  };
  return (
    <div class="context-doc-row" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <TextInput value={title} onInput={setTitle} onEnter={save} />
      <LinkButton onClick={save}>保存</LinkButton>
      <LinkButton onClick={close}>やめる</LinkButton>
    </div>
  );
};

const Row = ({ doc, first, last, change }: { doc: ContextRef; first: boolean; last: boolean; change: Change }) => {
  const [editing, setEditing] = useState(false);
  if (editing) return <Rename doc={doc} change={change} close={() => setEditing(false)} />;
  return (
    <div class="context-doc-row">
      <span class="context-doc-title" title={doc.title}>{doc.title}</span>
      <LinkButton disabled={first} onClick={() => void change(doc.id, { move: 'up' })}>上へ</LinkButton>
      <LinkButton disabled={last} onClick={() => void change(doc.id, { move: 'down' })}>下へ</LinkButton>
      <LinkButton onClick={() => setEditing(true)}>名前の変更</LinkButton>
      <LinkButton onClick={() => void change(doc.id, { hidden: true })}>隠す</LinkButton>
    </div>
  );
};

export const Docs = ({ ctx, context, fail }: { ctx: Ctx; context: Context; fail: (message: string) => void }) => {
  const { shown, hidden } = docsOf(context.refs);
  const [arranging, setArranging] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const change: Change = (ref, c) => {
    fail('');
    return ctx.host.contexts.updateDoc(context.id, ref, c).then(
      () => true,
      (e: Error) => (fail(e.message), false),
    );
  };
  const open = (id: string): void => {
    const ref = context.refs.find((r) => r.id === id);
    if (ref) ctx.host.open(ref.intent);
  };
  const list = (docs: ContextRef[]) => <ListBox items={docs.map((r) => ({ id: r.id, label: r.title, icon: '📄' }))} onSelect={open} />;
  return (
    <GroupBox label="資料">
      {!shown.length ? (
        <div class="context-empty">なし</div>
      ) : arranging ? (
        <div class="context-doc-rows">
          {shown.map((d, i) => (
            <Row key={d.id} doc={d} first={i === 0} last={i === shown.length - 1} change={change} />
          ))}
        </div>
      ) : (
        list(shown)
      )}
      {(shown.length > 0 || hidden.length > 0) && (
        <div class="context-docs-head">
          {hidden.length > 0 && <Checkbox label={`隠した資料（${hidden.length}）`} checked={showHidden} onChange={setShowHidden} />}
          {shown.length > 0 && <LinkButton onClick={() => setArranging(!arranging)}>{arranging ? '整理の終了' : '整理'}</LinkButton>}
        </div>
      )}
      {showHidden && hidden.length > 0 && (
        <div class="context-doc-rows">
          {hidden.map((d) => (
            <div key={d.id} class="context-doc-row">
              <span class="context-doc-title" title={d.title}>{d.title}</span>
              <LinkButton onClick={() => open(d.id)}>開く</LinkButton>
              <LinkButton onClick={() => void change(d.id, { hidden: false })}>戻す</LinkButton>
            </div>
          ))}
        </div>
      )}
    </GroupBox>
  );
};

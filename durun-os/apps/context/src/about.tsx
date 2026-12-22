// コンテキストの目的と、名前と目的のその場での変更。
import { useState } from 'preact/hooks';
import { Button, type Context, LinkButton, TextArea, TextInput } from '@durun-os/sdk';
import type { Ctx } from './index.tsx';
import { aboutChange } from './model.ts';
import { useAsk } from './state.tsx';

type Props = { ctx: Ctx; context: Context; fail: (message: string) => void };

/** 断られたら欄を残し、書いた内容を直せるようにする。 */
const Editor = ({ ctx, context, fail, close }: Props & { close: () => void }) => {
  // 開いたときの値と比べて、人間が変えた項目だけを送る。
  const [before] = useState({ name: context.name, goal: context.goal });
  const [name, setName] = useState(before.name);
  const [goal, setGoal] = useState(before.goal);
  const { busy, ask } = useAsk(fail);
  const cancel = (): void => {
    fail('');
    close();
  };
  const save = (): void => {
    const change = aboutChange(before, { name, goal });
    if (!change) return cancel();
    void ask(() => ctx.host.contexts.update(context.id, change).then(close));
  };
  return (
    <div class="context-about-edit" onKeyDown={(e) => e.key === 'Escape' && cancel()}>
      <label>
        名前
        <TextInput value={name} onInput={setName} onEnter={save} />
      </label>
      <label>
        目的
        <TextArea value={goal} onInput={setGoal} rows={3} />
      </label>
      <div class="context-about-buttons">
        <Button compact disabled={busy} onClick={save}>保存</Button>
        <Button compact onClick={cancel}>やめる</Button>
      </div>
    </div>
  );
};

export const About = ({ ctx, context, fail }: Props) => {
  const [editing, setEditing] = useState(false);
  if (editing) return <Editor ctx={ctx} context={context} fail={fail} close={() => setEditing(false)} />;
  return (
    <div class="context-about">
      {context.goal && <div class="context-goal" title={context.goal}>{context.goal}</div>}
      <LinkButton onClick={() => setEditing(true)}>名前と目的の変更</LinkButton>
    </div>
  );
};

// AskUserQuestion の答え。質問が複数ならタブで切り替え、全問に答えてから 1 度に送る。
import { Button, Checkbox, Radio, type Question, Tabs, TextInput } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import { type Choice, collectAnswers, emptyChoice, togglePick } from './model.ts';

type Props = { id: string; questions: Question[]; disabled: boolean; reason?: string; onSubmit: (answers: Record<string, string>) => void };

const OTHER = 'その他';

/** 選択肢の説明は選択肢の下に小さく出す。 */
const Options = ({ id, index, q, choice, disabled, set }: { id: string; index: number; q: Question; choice: Choice; disabled: boolean; set: (c: Choice) => void }) => {
  const multi = q.multiSelect === true;
  return (
    <div class="session-chat-options">
      {(q.options ?? []).map((o) => (
        <div key={o.label} class="session-chat-option">
          {multi ? (
            <Checkbox label={o.label} checked={choice.picked.includes(o.label)} disabled={disabled} onChange={() => set(togglePick(choice, o.label, true))} />
          ) : (
            <Radio label={o.label} name={`${id}-${index}`} checked={choice.picked.includes(o.label)} disabled={disabled} onSelect={() => set(togglePick(choice, o.label, false))} />
          )}
          {o.description && <div class="session-chat-optdesc">{o.description}</div>}
        </div>
      ))}
      <div class="session-chat-other">
        <span>{OTHER}</span>
        <TextInput value={choice.other} disabled={disabled} placeholder="自由に書く" onInput={(v) => set({ ...choice, other: v, picked: multi ? choice.picked : v.trim() ? [] : choice.picked })} />
      </div>
    </div>
  );
};

export const QuestionForm = ({ id, questions, disabled, reason, onSubmit }: Props) => {
  const [choices, setChoices] = useState<Choice[]>(() => questions.map(() => emptyChoice));
  const [active, setActive] = useState(0);
  const answers = collectAnswers(questions, choices);
  const set = (i: number, c: Choice): void => setChoices(choices.map((x, j) => (j === i ? c : x)));
  const q = questions[active];
  if (!q) return null;
  const body = (
    <>
      <div class="session-chat-question">{q.question}</div>
      <Options id={id} index={active} q={q} choice={choices[active] ?? emptyChoice} disabled={disabled} set={(c) => set(active, c)} />
    </>
  );
  return (
    <div class="session-chat-askform">
      {questions.length > 1 ? (
        <Tabs tabs={questions.map((x, i) => ({ id: String(i), label: `${choices[i]?.picked.length || choices[i]?.other.trim() ? '✓ ' : ''}${x.header ?? `質問 ${i + 1}`}` }))} active={String(active)} onSelect={(t) => setActive(Number(t))}>
          {body}
        </Tabs>
      ) : (
        body
      )}
      <div class="session-chat-askrow">
        <Button primary compact disabled={disabled || answers === undefined} title={reason ?? (answers === undefined ? '全部の質問に答えてください' : undefined)} onClick={() => answers && onSubmit(answers)}>
          答える
        </Button>
      </div>
    </div>
  );
};

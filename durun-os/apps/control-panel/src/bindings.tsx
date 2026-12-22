// 割り当ての分野。一覧で行を選び、下の欄で編集する（VS Code のキーボード ショートカットの一覧と、XP のプロパティの画面の組み合わせ）。
import { useEffect, useRef, useState } from 'preact/hooks';
import { type Binding, type BindingRow, type BindingsHost, Button, TextInput } from '@durun-os/sdk';
import { BindingForm, newBinding, withInput } from './bindingForm.tsx';
import { actionText, inputText, sourceText } from './bindingText.ts';

type Props = { bindings: BindingsHost; onActive: (key: string | undefined) => void };

/** 編集中の割り当て。id が無ければ新しく足す。 */
type Draft = { id?: string; binding: Binding; dirty: boolean };

const COLUMNS = ['コマンド', '入力', '条件', '定義元'];

const List = ({ rows, cells, selected, onSelect }: { rows: BindingRow[]; cells: (r: BindingRow) => string[]; selected?: string; onSelect: (r: BindingRow) => void }) => (
  <div class="ui-list control-panel-table">
    <div class="control-panel-scroll" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} class={r.id === selected ? 'is-selected' : r.removed ? 'is-removed' : ''} aria-selected={r.id === selected} onClick={() => onSelect(r)}>
              {cells(r).map((text, i) => (
                <td key={COLUMNS[i]} title={text}>
                  {text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

export const BindingsSection = ({ bindings, onActive }: Props) => {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft | undefined>();
  const commands = bindings.commands();
  const all = bindings.rows();
  const cells = (r: BindingRow): string[] => [actionText(r.binding, commands), inputText(r.binding.input), r.binding.when ?? '', sourceText(r)];
  const q = query.trim().toLowerCase();
  const rows = q ? all.filter((r) => cells(r).some((c) => c.toLowerCase().includes(q))) : all;
  const selected = all.find((r) => r.id === draft?.id);

  const cancel = useRef<(() => void) | undefined>();
  const [learning, setLearning] = useState(false);
  // 画面を離れたら、次の入力を奪わないよう待つのをやめる。
  useEffect(() => () => cancel.current?.(), []);
  const learn = (): void => {
    if (learning) return cancel.current?.();
    setLearning(true);
    cancel.current = bindings.learn((input) => {
      cancel.current = undefined;
      setLearning(false);
      if (input) setDraft((d) => d && { ...d, binding: withInput(d.binding, input), dirty: true });
    });
  };
  /** 別の行へ移るときは、待っていた入力がそちらに入らないようやめる。 */
  const edit = (next: Draft | undefined): void => {
    cancel.current?.();
    setDraft(next);
  };

  const add = (): void => edit({ binding: newBinding(commands[0]?.id ?? ''), dirty: true });
  const save = (): void => {
    if (!draft) return;
    const id = bindings.save(draft.binding, draft.id);
    setDraft({ id, binding: draft.binding, dirty: false });
  };
  const remove = (r: BindingRow): void => {
    bindings.remove(r.id);
    edit(undefined);
  };
  return (
    <div class="control-panel-fields">
      <div class="control-panel-row">
        <span class="control-panel-label is-short">検索</span>
        <TextInput type="search" value={query} onInput={setQuery} width={220} />
      </div>
      <List rows={rows} cells={cells} selected={draft?.id} onSelect={(r) => edit({ id: r.id, binding: r.binding, dirty: false })} />
      <div class="control-panel-buttons">
        <Button onClick={add}>追加</Button>
        <Button disabled={!selected || selected.removed} onClick={() => selected && remove(selected)}>
          削除
        </Button>
        <Button disabled={!selected?.removed} onClick={() => selected && bindings.restore(selected.id)}>
          元に戻す
        </Button>
      </div>
      {draft && !selected?.removed && (
        <BindingForm
          value={draft.binding}
          onChange={(binding) => setDraft({ ...draft, binding, dirty: true })}
          commands={commands}
          problem={bindings.problem(draft.binding)}
          conflicts={bindings.conflicts(draft.binding, draft.id).map((r) => actionText(r.binding, commands))}
          dirty={draft.dirty}
          onSave={save}
          learning={learning}
          onLearn={learn}
          onActive={onActive}
        />
      )}
    </div>
  );
};

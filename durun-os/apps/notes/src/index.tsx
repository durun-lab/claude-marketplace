// 新しい契約（defineApp、storage、stateVersion）で書いた小さなアプリ。モデルは素の TS、ビューだけが Preact に依存する。
import { render } from 'preact';
import './style.css';
import { useEffect, useState } from 'preact/hooks';
import { type AppModule, Button, defineApp } from '@durun-os/sdk';

const manifest = defineApp({ id: 'notes', title: 'メモ', icon: '📝', capabilities: ['storage'], events: { emits: ['notes.changed'], subscribes: [] }, stateVersion: 2, defaultSize: [320, 360] });

/** 版 1 は下書きの文字列だけだった。版 2 で、確定したメモの一覧を足した。 */
type NotesState = { items: string[]; draft: string };

const createModel = (initial: NotesState, save: (s: NotesState) => void) => {
  let s = initial;
  const subs = new Set<() => void>();
  const set = (next: NotesState): void => {
    s = next;
    save(s);
    for (const fn of subs) fn();
  };
  return {
    get: () => s,
    subscribe: (fn: () => void) => (subs.add(fn), () => void subs.delete(fn)),
    setDraft: (draft: string) => set({ ...s, draft }),
    commit: () => (s.draft.trim() ? set({ items: [...s.items, s.draft.trim()], draft: '' }) : undefined),
    remove: (i: number) => set({ ...s, items: s.items.filter((_, j) => j !== i) }),
  };
};
type Model = ReturnType<typeof createModel>;

const View = ({ model }: { model: Model }) => {
  const [s, setS] = useState(model.get());
  useEffect(() => model.subscribe(() => setS(model.get())), [model]);
  return (
    <div class="notes">
      <ul>
        {s.items.map((t, i) => (
          <li key={i}>
            <span>{t}</span>
            <Button onClick={() => model.remove(i)}>
              消す
            </Button>
          </li>
        ))}
        {!s.items.length && <li class="empty">メモはまだありません。</li>}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          model.commit();
        }}
      >
        <input value={s.draft} placeholder="メモを書いて Enter" onInput={(e) => model.setDraft(e.currentTarget.value)} />
      </form>
    </div>
  );
};

export const notesApp: AppModule<typeof manifest, NotesState> = {
  manifest,
  migrate: (old, from) => (from === 1 && typeof old === 'string' ? { items: [], draft: old } : undefined),
  mount: (el, ctx) => {
    const initial = ctx.state ?? { items: [], draft: '' };
    let items = initial.items;
    // 下書きの入力のたびには出さず、確定したメモが変わったときだけ知らせる。
    const save = (s: NotesState): void => {
      ctx.host.storage.save(s);
      if (s.items !== items) ctx.events.emit('notes.changed');
      items = s.items;
    };
    const model = createModel(initial, save);
    render(<View model={model} />, el);
    return { suspend: () => model.get(), dispose: () => render(null, el) };
  },
};

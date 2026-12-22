// アプリ「差分」。会話の作業フォルダで変わったファイルと差分を見て、行への指摘をまとめて 1 通で会話へ送る。
// 葉の Intent の target が会話の id。会話の窓から開くと、会話の葉の隣に置かれる。
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, type ChangedFile, type Conversation, type DiffBase, defineApp, ListBox, Select, TextInput, Toolbar } from '@durun-os/sdk';
import { DiffView } from './diff.tsx';
import { useChangeSet, useConversations, useFileDiff, useSettled } from './hooks.ts';
import { BASE_LABELS, pickable, type ReviewComment, reviewMessage, sendable, statusMark, type Writings } from './model.ts';
import './style.css';

const manifest = defineApp({ id: 'review', title: '差分', icon: '🔍', capabilities: ['changes', 'sessions', 'sessions.control', 'storage'], stateVersion: 1, defaultSize: [820, 560] });

/** 送る前の指摘を、葉を休ませても失わないように覚える。target が替われば捨てる。 */
type ReviewState = { target: string; base: DiffBase; path?: string; comments: ReviewComment[]; summary: string; writings?: Writings };
type Ctx = AppContext<typeof manifest, ReviewState>;

/** VS Code のソース管理に倣い、ファイル名を先に、フォルダを薄く後ろに出す。狭い葉でも名前が切れないため。 */
const fileLabel = (f: ChangedFile, count: number) => (
  <span class="review-file" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
    <span class={`review-mark review-mark-${f.status}`}>{statusMark(f.status)}</span>
    <span class="review-path">
      {f.path.split('/').pop()}
      <span class="review-dir">{f.path.split('/').slice(0, -1).join('/')}</span>
    </span>
    <span class="review-count">{f.binary ? 'bin' : `+${f.additions} −${f.deletions}`}</span>
    {count > 0 && <span class="review-badge">{count}</span>}
  </span>
);

const Picker = ({ list, choose }: { list: Conversation[]; choose: (id: string) => void }) => (
  <div class="review-pick">
    <Select value="" options={[{ value: '', label: '（会話を選ぶ）' }, ...pickable(list).map((c) => ({ value: c.id, label: c.title }))]} onChange={choose} width="100%" />
  </div>
);

const SendBar = ({ ctx, c, s, set, baseLabel }: { ctx: Ctx; c: Conversation; s: ReviewState; set: (p: Partial<ReviewState>) => void; baseLabel: string }) => {
  const [status, setStatus] = useState('');
  const ready = sendable(s.comments);
  const no = c.can.send === true ? undefined : c.can.send.no;
  const send = (): void => {
    setStatus('送信中');
    ctx.host.sessions.send(c.id, { clientId: crypto.randomUUID(), text: reviewMessage(ready, { baseLabel, summary: s.summary }) }).then(
      (d) => {
        if (d.state === 'failed') return setStatus(d.reason ?? '送れませんでした');
        set({ comments: [], summary: '' });
        setStatus('送りました');
      },
      (e: Error) => setStatus(e.message),
    );
  };
  return (
    <div class="review-send">
      <TextInput value={s.summary} onInput={(summary) => set({ summary })} placeholder="全体へのひとこと" width="100%" />
      <span class="review-status">{no ?? status}</span>
      <Button primary disabled={!ready.length || no !== undefined} title={no} onClick={send}>
        送る（{ready.length} 件）
      </Button>
    </div>
  );
};

const Review = ({ ctx, c, s, set }: { ctx: Ctx; c: Conversation; s: ReviewState; set: (p: Partial<ReviewState>) => void }) => {
  const [tick, setTick] = useState(0);
  const settled = useSettled(c);
  const changes = useChangeSet(ctx.host.changes, c.id, s.base, tick + settled);
  const files = changes.value?.files ?? [];
  const path = files.some((f) => f.path === s.path) ? s.path : files[0]?.path;
  const diff = useFileDiff(ctx.host.changes, c.id, s.base, path, changes.value);
  const edit = {
    comments: s.comments,
    save: (x: Omit<ReviewComment, 'id'>, id?: string) => set({ comments: id ? s.comments.map((o) => (o.id === id ? { ...x, id } : o)) : [...s.comments, { ...x, id: crypto.randomUUID() }] }),
    remove: (id: string) => set({ comments: s.comments.filter((o) => o.id !== id) }),
    writings: s.writings ?? {},
    write: (writings: Writings) => set({ writings }),
  };
  const base = (b: DiffBase) => ({ id: b, label: BASE_LABELS[b], on: s.base === b, onClick: () => set({ base: b }) });
  const error = changes.error || changes.value?.error;
  return (
    <div class="review-main">
      <div class="review-head" title={changes.value?.root ?? c.cwd}>
        <span class="review-title">{c.title}</span>
        <span class="review-root">{changes.value?.root ?? c.cwd}</span>
      </div>
      <Toolbar items={[base('head'), base('branch'), 'sep', { id: 'reload', label: '再読み込み', disabled: changes.loading, onClick: () => setTick((n) => n + 1) }]} />
      {error && <div class="review-error">{error}</div>}
      <div class="review-body">
        <div class="review-files">
          {files.length ? <ListBox items={files.map((f) => ({ id: f.path, label: fileLabel(f, s.comments.filter((x) => x.path === f.path).length) }))} selected={path} onSelect={(p) => set({ path: p })} /> : <div class="review-note">{changes.loading ? '読み込み中' : '変更なし'}</div>}
        </div>
        <div class="review-diff">{diff.value && diff.value.path === path ? <DiffView diff={diff.value} edit={edit} /> : <div class="review-note">{diff.error || (path ? '読み込み中' : '')}</div>}</div>
      </div>
      <SendBar ctx={ctx} c={c} s={s} set={set} baseLabel={changes.value?.baseLabel || BASE_LABELS[s.base]} />
    </div>
  );
};

type Held = { current: ReviewState | undefined };

const Target = ({ ctx, c, held }: { ctx: Ctx; c: Conversation; held: Held }) => {
  const initial = held.current?.target === c.id ? held.current : undefined;
  const [s, setS] = useState<ReviewState>(initial ?? { target: c.id, base: 'head', comments: [], summary: '' });
  const set = (p: Partial<ReviewState>): void =>
    setS((o) => {
      held.current = { ...o, ...p };
      return held.current;
    });
  return <Review ctx={ctx} c={c} s={s} set={set} />;
};

const View = ({ ctx, held }: { ctx: Ctx; held: Held }) => {
  const [target, setTarget] = useState(ctx.intent.target ?? '');
  const list = useConversations(ctx.host.sessions);
  const c = list.find((x) => x.id === target);
  const choose = (id: string): void => {
    const context = list.find((x) => x.id === id)?.context;
    setTarget(id);
    ctx.setIntent({ action: 'view', type: manifest.id, target: id, ...(context ? { context } : {}) });
  };
  if (!target) return <Picker list={list} choose={choose} />;
  if (!c) return <div class="review-note">{list.length ? 'この会話はありません' : '読み込み中'}</div>;
  return <Target key={c.id} ctx={ctx} c={c} held={held} />;
};

export const reviewApp: AppModule<typeof manifest, ReviewState> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('review');
    const held: Held = { current: ctx.state };
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} held={held} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => held.current, dispose: () => render(null, el) };
  },
};

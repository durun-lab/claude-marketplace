// アプリ「差分」。会話の作業フォルダで変わったファイルと差分を見て、行への指摘をまとめて 1 通で会話へ送る。
// 会話に頼まれたレビューがあれば、その範囲を開き、送った答えで頼みを終える。
// 葉の Intent の target が会話の id。会話の窓から開くと、会話の葉の隣に置かれる。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, type ChangedFile, type Conversation, type DiffTarget, defineApp, ListBox, type ReviewRequest, Select, TextInput, Toolbar } from '@durun-os/sdk';
import { CompareBar } from './compare.tsx';
import { DiffView } from './diff.tsx';
import { useBranches, useChangeSet, useConversations, useFileDiff, useSettled } from './hooks.ts';
import { afterSent, approveBlock, approveMessage, BASE_LABELS, compareTarget, followRequest, isCompare, isRange, migrateState, pickable, RANGE_LABEL, type ReviewComment, reviewMessage, type ReviewState, sendable, STATE_VERSION, statusMark, type Writings } from './model.ts';
import { ApproveButton, RequestBar, useRequests, useSeen } from './request.tsx';
import './style.css';

const manifest = defineApp({ id: 'review', title: '差分', icon: '🔍', capabilities: ['changes', 'sessions', 'sessions.control', 'reviews', 'storage'], stateVersion: STATE_VERSION, defaultSize: [820, 560] });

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

/** 関数を渡すと、呼んだ時点ではなく今の値から差し替える分を作る。 */
type SetState = (p: Partial<ReviewState> | ((s: ReviewState) => Partial<ReviewState>)) => void;
/** noApprove は、指摘なしで返せない理由。 */
type SendBarProps = { ctx: Ctx; c: Conversation; s: ReviewState; set: SetState; baseLabel: string; request: ReviewRequest | undefined; noApprove: string | undefined };

const SendBar = ({ ctx, c, s, set, baseLabel, request, noApprove }: SendBarProps) => {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = sendable(s.comments);
  const no = c.can.send === true ? undefined : c.can.send.no;
  const where = { base: s.base, baseLabel, summary: s.summary, requested: request !== undefined };
  const send = (text: string, comments: ReviewComment[]): void => {
    const sent = { comments, summary: s.summary };
    const msg = { clientId: crypto.randomUUID(), text };
    setBusy(true);
    setStatus('送信中');
    (request ? ctx.host.reviews.answer(request.id, msg) : ctx.host.sessions.send(c.id, msg)).then(
      (d) => {
        setBusy(false);
        if (d.state === 'failed') return setStatus(`送れませんでした: ${d.reason ?? '理由は分かりません'}`);
        set((now) => afterSent(now, sent));
        setStatus('送りました');
      },
      (e: Error) => (setBusy(false), setStatus(`送れませんでした: ${e.message}`)),
    );
  };
  return (
    <div class="review-send">
      <TextInput value={s.summary} onInput={(summary) => set({ summary })} placeholder="全体へのひとこと" width="100%" />
      <span class="review-status" title={no ?? status}>{no ?? status}</span>
      {request && <ApproveButton no={busy ? '送信中' : (no ?? noApprove)} onClick={() => send(approveMessage(where), [])} />}
      <Button primary disabled={!ready.length || busy || no !== undefined} title={no} onClick={() => send(reviewMessage(ready, where), ready)}>
        送る（{ready.length} 件）
      </Button>
    </div>
  );
};

const Review = ({ ctx, c, s, set, request }: Omit<SendBarProps, 'baseLabel' | 'noApprove'>) => {
  const [tick, setTick] = useState(0);
  const settled = useSettled(c);
  const changes = useChangeSet(ctx.host.changes, c.id, s.base, tick + settled, request?.id);
  // 比較の欄は、選んで見ている間と、選ぼうとして開いた間だけ出す。
  const [picking, setPicking] = useState(false);
  const comparing = picking || isCompare(s.base);
  const branches = useBranches(ctx.host.changes, c.id, comparing, tick + settled);
  const files = changes.value?.files ?? [];
  const path = files.some((f) => f.path === s.path) ? s.path : files[0]?.path;
  const diff = useFileDiff(ctx.host.changes, c.id, s.base, path, changes.value);
  const shown = !changes.loading && !!changes.value && !changes.value.error && (path === undefined || (!diff.loading && diff.value?.path === path));
  const seen = useSeen(request, s.base, shown);
  const noApprove = approveBlock({ comments: sendable(s.comments).length, writings: s.writings, seen, shown });
  const edit = {
    comments: s.comments,
    save: (x: Omit<ReviewComment, 'id'>, id?: string) => set({ comments: id ? s.comments.map((o) => (o.id === id ? { ...x, id } : o)) : [...s.comments, { ...x, id: crypto.randomUUID() }] }),
    remove: (id: string) => set({ comments: s.comments.filter((o) => o.id !== id) }),
    writings: s.writings ?? {},
    write: (writings: Writings) => set({ writings }),
  };
  const base = (b: DiffTarget) => ({ id: b, label: b === 'head' || b === 'branch' ? BASE_LABELS[b] : RANGE_LABEL, on: !picking && s.base === b, onClick: () => (setPicking(false), set({ base: b })) });
  const compare = { id: 'compare', label: '比較', on: comparing, onClick: () => (s.compare ? set({ base: compareTarget(s.compare) }) : setPicking(true)) };
  // 答えた後も、見ている範囲が選ばれていることを示す。
  const range = [request?.base, s.base].find((b) => b !== undefined && isRange(b) && !isCompare(b));
  const error = changes.error || changes.value?.error;
  return (
    <div class="review-main">
      <div class="review-head" title={changes.value?.root ?? c.cwd}>
        <span class="review-title">{c.title}</span>
        <span class="review-root">{changes.value?.root ?? c.cwd}</span>
      </div>
      {request && <RequestBar request={request} />}
      <Toolbar items={[...(range ? [base(range)] : []), base('head'), base('branch'), compare, 'sep', { id: 'reload', label: '再読み込み', disabled: changes.loading, onClick: () => setTick((n) => n + 1) }]} />
      {comparing && <CompareBar key={String(s.compare && compareTarget(s.compare))} value={s.compare} branches={branches.value} error={branches.error} onShow={(picked) => (setPicking(false), set({ compare: picked, base: compareTarget(picked), path: undefined }))} />}
      {error && <div class="review-error">{error}</div>}
      <div class="review-body">
        <div class="review-files">
          {files.length ? <ListBox items={files.map((f) => ({ id: f.path, label: fileLabel(f, s.comments.filter((x) => x.path === f.path).length) }))} selected={path} onSelect={(p) => set({ path: p })} /> : <div class="review-note">{changes.loading ? '読み込み中' : '変更なし'}</div>}
        </div>
        <div class="review-diff">{diff.value && diff.value.path === path ? <DiffView diff={diff.value} edit={edit} /> : <div class="review-note">{diff.error || (path ? '読み込み中' : '')}</div>}</div>
      </div>
      <SendBar ctx={ctx} c={c} s={s} set={set} baseLabel={changes.value?.baseLabel || (s.base === 'head' || s.base === 'branch' ? BASE_LABELS[s.base] : s.base)} request={request} noApprove={noApprove} />
    </div>
  );
};

type Held = { current: ReviewState | undefined };

const Target = ({ ctx, c, held, request }: { ctx: Ctx; c: Conversation; held: Held; request: ReviewRequest | undefined }) => {
  const initial = held.current?.target === c.id ? held.current : undefined;
  const [s, setS] = useState<ReviewState>(() => followRequest(initial ?? { target: c.id, base: 'head', comments: [], summary: '' }, request));
  const set: SetState = (p) =>
    setS((o) => {
      held.current = { ...o, ...(typeof p === 'function' ? p(o) : p) };
      return held.current;
    });
  useEffect(() => set(followRequest(s, request)), [request?.id]);
  return <Review ctx={ctx} c={c} s={s} set={set} request={request} />;
};

const View = ({ ctx, held }: { ctx: Ctx; held: Held }) => {
  const [target, setTarget] = useState(ctx.intent.target ?? '');
  const list = useConversations(ctx.host.sessions);
  const requests = useRequests(ctx.host.reviews);
  const c = list.find((x) => x.id === target);
  const choose = (id: string): void => {
    const context = list.find((x) => x.id === id)?.context;
    setTarget(id);
    ctx.setIntent({ action: 'view', type: manifest.id, target: id, ...(context ? { context } : {}) });
  };
  if (!target) return <Picker list={list} choose={choose} />;
  // 頼みを読む前に開くと、頼まれていない範囲を一度読んでしまう。
  if (!requests) return <div class="review-note">読み込み中</div>;
  if (!c) return <div class="review-note">{list.length ? 'この会話はありません' : '読み込み中'}</div>;
  return <Target key={c.id} ctx={ctx} c={c} held={held} request={requests.find((r) => r.conversation === c.id)} />;
};

export const reviewApp: AppModule<typeof manifest, ReviewState> = {
  manifest,
  migrate: migrateState,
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

// アプリ「エクスプローラー」。この PC のフォルダを閲覧する（Windows XP のエクスプローラーに倣う）。
// 履歴と並べ方は mount ごとの createNav が持つ。モジュールは全部の窓で共有されるので、モジュール直下に状態を置かない。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, defineApp, type FileEntry, type FileRoot, LinkButton, SplitView, TaskBox, TextInput, Toolbar } from '@durun-os/sdk';
import { createNav, DEFAULT_SORT, type ExplorerState, formatSize, formatTime, joinPath, kindLabel, type Nav, parentOf, type SortKey, sortEntries } from './model.ts';
import './style.css';

const manifest = defineApp({
  id: 'explorer',
  title: 'エクスプローラー',
  icon: '📁',
  capabilities: ['files', 'storage'],
  stateVersion: 1,
  defaultSize: [760, 500],
  commands: [
    { id: 'back', title: '前のフォルダへ戻る', args: [] },
    { id: 'forward', title: '次のフォルダへ進む', args: [] },
    { id: 'up', title: '1 つ上のフォルダへ移る', args: [] },
    { id: 'go', title: '指定したフォルダへ移る', args: [{ name: 'path', type: 'string' }] },
  ],
});
type Ctx = AppContext<typeof manifest, ExplorerState>;

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: 'name', label: '名前' },
  { key: 'size', label: 'サイズ' },
  { key: 'kind', label: '種類' },
  { key: 'mtime', label: '更新日時' },
];

type Listing = { path: string; entries?: FileEntry[]; error?: string };

/** パスが替わる（または再読み込みの合図が来る）たびに一覧を読む。古い読みの結果は捨てる。 */
const useListing = (ctx: Ctx, path: string, tick: number): Listing | undefined => {
  const [listing, setListing] = useState<Listing>();
  useEffect(() => {
    if (!path) return;
    let live = true;
    ctx.host.files.list(path).then(
      (entries) => live && setListing({ path, entries }),
      (e: Error) => live && setListing({ path, error: e.message }),
    );
    return () => void (live = false);
  }, [ctx, path, tick]);
  return listing?.path === path ? listing : undefined;
};

const useNavState = (nav: Nav): ExplorerState => {
  const [state, setState] = useState(nav.get());
  useEffect(() => nav.subscribe(setState), [nav]);
  return state;
};

const Rows = ({ ctx, nav, state, entries }: { ctx: Ctx; nav: Nav; state: ExplorerState; entries: FileEntry[] }) => {
  const [selected, setSelected] = useState('');
  const open = (e: FileEntry): void => {
    const path = joinPath(state.path, e.name);
    if (e.kind === 'dir') return nav.go(path);
    void ctx.host.files.openPath(path).catch((err: Error) => ctx.fail(err));
  };
  return (
    <>
      {sortEntries(entries, state.sort).map((e) => (
        <tr key={e.name} class={`explorer-row${selected === e.name ? ' is-selected' : ''}`} aria-selected={selected === e.name} onClick={() => setSelected(e.name)} onDblClick={() => open(e)}>
          <td class="explorer-name">
            <span class="explorer-icon">{e.kind === 'dir' ? '📁' : e.kind === 'link' ? '🔗' : '📄'}</span>
            {e.name}
          </td>
          <td class="explorer-size">{formatSize(e)}</td>
          <td>{kindLabel(e)}</td>
          <td>{formatTime(e.mtime)}</td>
        </tr>
      ))}
    </>
  );
};

const List = ({ ctx, nav, state, listing }: { ctx: Ctx; nav: Nav; state: ExplorerState; listing: Listing | undefined }) => (
  <div class="explorer-list">
    <table class="explorer-table">
      <thead>
        <tr>
          {COLUMNS.map((c) => (
            <th key={c.key} class={`explorer-col-${c.key}`} onClick={() => nav.sortBy(c.key)}>
              {c.label}
              {state.sort.key === c.key && <span class="explorer-arrow">{state.sort.desc ? '▼' : '▲'}</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{listing?.entries && <Rows key={state.path} ctx={ctx} nav={nav} state={state} entries={listing.entries} />}</tbody>
    </table>
    {listing?.error && <div class="explorer-error">{listing.error}</div>}
    {!listing && <div class="explorer-note">読み込み中</div>}
    {listing?.entries && !listing.entries.length && <div class="explorer-note">このフォルダーは空です。</div>}
  </div>
);

const Address = ({ nav, path }: { nav: Nav; path: string }) => {
  const [text, setText] = useState(path);
  useEffect(() => setText(path), [path]);
  return (
    <div class="explorer-address">
      <span>アドレス</span>
      <TextInput value={text} onInput={setText} onEnter={(v) => nav.go(v)} width="100%" />
    </div>
  );
};

const Explorer = ({ ctx, nav }: { ctx: Ctx; nav: Nav }) => {
  const state = useNavState(nav);
  const [tick, setTick] = useState(0);
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const listing = useListing(ctx, state.path, tick);
  useEffect(() => {
    ctx.host.files.roots().then((r) => {
      setRoots(r);
      if (!nav.get().path && r[0]) nav.go(r[0].path);
    }, (e: Error) => ctx.fail(e));
  }, [ctx, nav]);
  const items = [
    { id: 'back', label: '戻る', icon: '◀', disabled: !state.back.length, onClick: nav.back },
    { id: 'forward', label: '進む', icon: '▶', disabled: !state.forward.length, onClick: nav.forward },
    { id: 'up', label: '上へ', icon: '▲', disabled: parentOf(state.path) === undefined, onClick: nav.up },
    'sep' as const,
    { id: 'reload', label: '更新', onClick: () => setTick((n) => n + 1) },
  ];
  const side = (
    <TaskBox title="場所">
      {roots.map((r) => (
        <div key={r.path}>
          <LinkButton onClick={() => nav.go(r.path)}>{r.name}</LinkButton>
        </div>
      ))}
    </TaskBox>
  );
  return (
    <div class="explorer-main">
      <Toolbar items={items} />
      <Address nav={nav} path={state.path} />
      <SplitView side={side}>
        <List ctx={ctx} nav={nav} state={state} listing={listing} />
      </SplitView>
    </div>
  );
};

export const explorerApp: AppModule<typeof manifest, ExplorerState> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('explorer');
    const nav = createNav(ctx.state ?? { path: ctx.intent.target ?? '', back: [], forward: [], sort: DEFAULT_SORT });
    // 開き直しでいまのフォルダに戻れるよう、移るたびに葉の Intent の target へ入れる。
    ctx.register(nav.subscribe((s) => ctx.setIntent({ action: 'view', type: manifest.id, target: s.path })));
    render(
      <AppBoundary onError={ctx.fail}>
        <Explorer ctx={ctx} nav={nav} />
      </AppBoundary>,
      el,
    );
    return {
      suspend: () => nav.get(),
      dispose: () => render(null, el),
      commands: {
        back: nav.back,
        forward: nav.forward,
        up: nav.up,
        go: (args) => (typeof args.path === 'string' && args.path.trim() ? nav.go(args.path) : false),
      },
    };
  },
};

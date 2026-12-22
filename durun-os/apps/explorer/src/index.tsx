// アプリ「エクスプローラー」。この PC のフォルダを閲覧する（Windows XP のエクスプローラーに倣う）。
// 履歴・幅・並べ方は mount ごとの createNav が持つ。モジュールは全部の窓で共有されるので、モジュール直下に状態を置かない。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Checkbox, defineApp, Dialog, type FileEntry, type FileRoot, LinkButton, type MenuBarMenu, MenuBar, SplitView, StatusBar, TaskBox, TextInput, Toolbar } from '@durun-os/sdk';
import { Preview } from './preview.tsx';
import { addFavorite, createNav, displayName, type ExplorerState, favoriteLabels, FAVORITES_MAX, folderTitle, formatSize, formatTime, initialState, isFavorite, joinPath, kindLabel, migrateState, STATE_VERSION, type Nav, NO_SELECTION, parentOf, parseFavorites, previewTarget, removeFavorite, pickSelection, pruneSelection, type Selection, selectAll, type SortKey, sortEntries, statusFields, type ViewOptions, visibleEntries, shownLayout, type ColumnWidths } from './model.ts';
import './style.css';

const manifest = defineApp({
  id: 'explorer',
  title: 'エクスプローラー',
  icon: '📁',
  capabilities: ['files', 'storage', 'settings'],
  stateVersion: STATE_VERSION,
  defaultSize: [760, 500],
  commands: [
    { id: 'back', title: '前のフォルダへ戻る', args: [] },
    { id: 'forward', title: '次のフォルダへ進む', args: [] },
    { id: 'up', title: '1 つ上のフォルダへ移る', args: [] },
    { id: 'go', title: '指定したフォルダへ移る', args: [{ name: 'path', type: 'string' }] },
  ],
  // Windows のフォルダ オプションと同じく、全部の窓で共有する。
  settings: [
    { key: 'explorer.showHidden', type: 'boolean', title: '隠しファイルの表示', help: 'オンにすると、名前が . で始まるファイルとフォルダも一覧に出す。', default: false },
    { key: 'explorer.showExtensions', type: 'boolean', title: '拡張子の表示', help: 'オフにすると、ファイル名の最後の . 以降を一覧で省く。', default: true },
    { key: 'explorer.showPreview', type: 'boolean', title: 'プレビューの表示', help: 'オンにすると、選んだファイルの中身を右の欄に出す。', default: false },
    // パスの配列を JSON の文字列で持つ。「お気に入り」のメニューで足し引きする。
    { key: 'explorer.favorites', type: 'string', title: 'お気に入り', default: '[]', hidden: true },
  ],
});
type Ctx = AppContext<typeof manifest, ExplorerState>;

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: 'name', label: '名前' },
  { key: 'size', label: 'サイズ' },
  { key: 'kind', label: '種類' },
  { key: 'mtime', label: '更新日時' },
];
const SORT_LABELS: Record<SortKey, string> = { name: '名前', size: 'サイズ', kind: '種類', mtime: '更新日時' };
const CELL_PADDING = 16;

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

const readOptions = (ctx: Ctx): ViewOptions => ({
  showHidden: ctx.host.settings.get('explorer.showHidden') === true,
  showExtensions: ctx.host.settings.get('explorer.showExtensions') !== false,
});

const useSetting = <T,>(ctx: Ctx, read: (ctx: Ctx) => T): T => {
  const [value, setValue] = useState(() => read(ctx));
  useEffect(() => ctx.host.settings.onChange(() => setValue(() => read(ctx))), [ctx, read]);
  return value;
};

const readPreview = (ctx: Ctx): boolean => ctx.host.settings.get('explorer.showPreview') === true;
const readFavorites = (ctx: Ctx): unknown => ctx.host.settings.get('explorer.favorites');

/** 掴んだ間の横の動きを、開始時の値からの差で受ける。 */
const dragX = (e: PointerEvent, start: number, set: (v: number) => void): void => {
  const el = e.currentTarget as HTMLElement;
  const x0 = e.clientX;
  el.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent): void => set(start + m.clientX - x0);
  const up = (): void => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
};

/** 列の中身の一番広い幅に合わせる。見出しと全部の行の、中身を包む span の幅を測る。 */
const fitColumn = (th: HTMLElement, index: number): number => {
  const table = th.closest('table');
  const cells = [th, ...(table?.querySelectorAll<HTMLElement>(`tbody tr > :nth-child(${index + 1})`) ?? [])];
  return Math.max(...cells.map((c) => (c.firstElementChild as HTMLElement | null)?.getBoundingClientRect().width ?? 0)) + CELL_PADDING;
};

const cellText = (e: FileEntry, key: SortKey, opts: ViewOptions): string => {
  if (key === 'name') return displayName(e, opts.showExtensions);
  if (key === 'size') return formatSize(e);
  if (key === 'kind') return kindLabel(e);
  return formatTime(e.mtime);
};

const iconOf = (e: FileEntry): string => (e.kind === 'dir' ? '📁' : e.kind === 'link' ? '🔗' : '📄');

type ListProps = { nav: Nav; state: ExplorerState; widths: ColumnWidths; listing: Listing | undefined; rows: FileEntry[]; opts: ViewOptions; sel: Selection; pick: (name: string, e: MouseEvent) => void; clear: () => void; open: (e: FileEntry) => void };

const List = ({ nav, state, widths, listing, rows, opts, sel, pick, clear, open }: ListProps) => (
  <div class="explorer-list" onClick={clear}>
    <table class="explorer-table" style={{ width: COLUMNS.reduce((n, c) => n + widths[c.key], 0) }}>
      <colgroup>
        {COLUMNS.map((c) => (
          <col key={c.key} style={{ width: widths[c.key] }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {COLUMNS.map((c, i) => (
            <th key={c.key} onClick={(e) => (e.stopPropagation(), nav.sortBy(c.key))}>
              <span class="explorer-head">
                {c.label}
                {state.sort.key === c.key && <span class="explorer-arrow">{state.sort.desc ? '▼' : '▲'}</span>}
              </span>
              <span
                class="explorer-grip"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => (e.stopPropagation(), dragX(e, widths[c.key], (w) => nav.setWidth(c.key, w, widths)))}
                onDblClick={(e) => nav.setWidth(c.key, fitColumn(e.currentTarget.parentElement as HTMLElement, i), widths)}
              />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((e) => (
          <tr key={e.name} class={`explorer-row${sel.names.has(e.name) ? ' is-selected' : ''}${e.hidden ? ' is-hidden' : ''}`} aria-selected={sel.names.has(e.name)} onClick={(ev) => (ev.stopPropagation(), pick(e.name, ev))} onDblClick={() => open(e)}>
            {COLUMNS.map((c) => (
              <td key={c.key} class={c.key === 'size' ? 'explorer-size' : undefined}>
                <span>
                  {c.key === 'name' && <span class="explorer-icon">{iconOf(e)}</span>}
                  {cellText(e, c.key, opts)}
                </span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    {listing?.error && <div class="explorer-error">{listing.error}</div>}
    {!listing && <div class="explorer-note">読み込み中</div>}
    {listing?.entries && !rows.length && <div class="explorer-note">このフォルダーは空です。</div>}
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

type DialogKind = 'options' | 'about';

const OptionsDialog = ({ ctx, opts, preview, onClose }: { ctx: Ctx; opts: ViewOptions; preview: boolean; onClose: () => void }) => {
  const flag = (key: string, label: string, checked: boolean) => <Checkbox label={label} checked={checked} onChange={(v) => ctx.host.settings.set(key, v)} />;
  return (
    <div class="explorer-modal">
      <Dialog title="フォルダ オプション" icon="📁" onClose={onClose} buttons={[{ label: 'OK', primary: true, onClick: onClose }]}>
        <div class="explorer-options">
          {flag('explorer.showHidden', '隠しファイルおよび隠しフォルダを表示する', opts.showHidden)}
          {flag('explorer.showExtensions', '登録されている拡張子は表示する', opts.showExtensions)}
          {flag('explorer.showPreview', 'プレビューを表示する', preview)}
        </div>
      </Dialog>
    </div>
  );
};

const AboutDialog = ({ onClose }: { onClose: () => void }) => (
  <div class="explorer-modal">
    <Dialog title="エクスプローラーについて" icon="📁" onClose={onClose} buttons={[{ label: 'OK', primary: true, onClick: onClose }]}>
      <div>durun-os のエクスプローラー。この PC のフォルダを見て、ファイルの中身を確かめ、既定のアプリで開きます。</div>
    </Dialog>
  </div>
);

/** 「お気に入り」のメニュー。いまのフォルダの足し外しと、覚えたフォルダの一覧。 */
const favoritesMenu = (ctx: Ctx, nav: Nav, path: string, raw: unknown): MenuBarMenu => {
  const list = parseFavorites(raw);
  const save = (next: string[]): void => ctx.host.settings.set('explorer.favorites', JSON.stringify(next));
  const added = isFavorite(list, path);
  const toggle = added
    ? { label: 'お気に入りから外す(R)', onSelect: () => save(removeFavorite(list, path)) }
    : { label: 'お気に入りに追加(A)', disabled: !path || list.length >= FAVORITES_MAX, onSelect: () => save(addFavorite(list, path)) };
  const folders = favoriteLabels(list).map((f) => ({ label: f.label, icon: '📁', onSelect: () => nav.go(f.path) }));
  return { label: 'お気に入り(A)', items: folders.length ? [toggle, 'sep', ...folders] : [toggle] };
};

const Explorer = ({ ctx, nav }: { ctx: Ctx; nav: Nav }) => {
  const state = useNavState(nav);
  const opts = useSetting(ctx, readOptions);
  const preview = useSetting(ctx, readPreview);
  const favorites = useSetting(ctx, readFavorites);
  const [tick, setTick] = useState(0);
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [sel, setSel] = useState<Selection>(NO_SELECTION);
  const [dialog, setDialog] = useState<DialogKind>();
  const listing = useListing(ctx, state.path, tick);
  const rows = sortEntries(visibleEntries(listing?.entries ?? [], opts), state.sort);
  const order = rows.map((e) => e.name);
  // フォルダが替わったら選びなおし、同じフォルダでも一覧から消えた名前は外す。
  useEffect(() => setSel(NO_SELECTION), [state.path]);
  useEffect(() => setSel((s) => pruneSelection(s, order)), [order.join('\n')]);
  useEffect(() => {
    ctx.host.files.roots().then((r) => {
      setRoots(r);
      if (!nav.get().path && r[0]) nav.go(r[0].path);
    }, (e: Error) => ctx.fail(e));
  }, [ctx, nav]);
  const open = (e: FileEntry): void => {
    const path = joinPath(state.path, e.name);
    if (e.kind === 'dir') return nav.go(path);
    void ctx.host.files.openPath(path).catch((err: Error) => ctx.fail(err));
  };
  const openSelected = (): void => rows.filter((e) => sel.names.has(e.name)).forEach(open);
  const refresh = (): void => setTick((n) => n + 1);
  const toggle = (key: string, on: boolean): void => ctx.host.settings.set(key, !on);
  const menus: MenuBarMenu[] = [
    { label: 'ファイル(F)', items: [{ label: '開く(O)', disabled: !sel.names.size, onSelect: openSelected }, 'sep', { label: '閉じる(C)', onSelect: ctx.close }] },
    { label: '編集(E)', items: [{ label: 'すべて選択(A)', shortcut: 'Ctrl+A', disabled: !rows.length, onSelect: () => setSel(selectAll(order)) }] },
    {
      label: '表示(V)',
      items: [
        ...(Object.keys(SORT_LABELS) as SortKey[]).map((k) => ({ label: `${SORT_LABELS[k]}で並べ替え`, checked: state.sort.key === k, radio: true, onSelect: () => nav.setSort(k) })),
        'sep',
        { label: '隠しファイルを表示', checked: opts.showHidden, onSelect: () => toggle('explorer.showHidden', opts.showHidden) },
        { label: 'プレビュー(P)', checked: preview, onSelect: () => toggle('explorer.showPreview', preview) },
        'sep',
        { label: '最新の情報に更新(R)', shortcut: 'F5', onSelect: refresh },
      ],
    },
    favoritesMenu(ctx, nav, state.path, favorites),
    { label: 'ツール(T)', items: [{ label: 'フォルダ オプション(O)...', onSelect: () => setDialog('options') }] },
    { label: 'ヘルプ(H)', items: [{ label: 'エクスプローラーについて(A)', onSelect: () => setDialog('about') }] },
  ];
  const items = [
    { id: 'back', label: '戻る', icon: '◀', disabled: !state.back.length, onClick: nav.back },
    { id: 'forward', label: '進む', icon: '▶', disabled: !state.forward.length, onClick: nav.forward },
    { id: 'up', label: '上へ', icon: '▲', disabled: parentOf(state.path) === undefined, onClick: nav.up },
    'sep' as const,
    { id: 'reload', label: '更新', onClick: refresh },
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
  const status = statusFields(rows, sel);
  const target = previewTarget(rows, sel);
  const shown = shownLayout(state, preview);
  return (
    <div class="explorer-main" style={`--explorer-side:${shown.side}px;--explorer-preview:${state.preview}px`}>
      <MenuBar menus={menus} />
      <Toolbar items={items} />
      <Address nav={nav} path={state.path} />
      <div class="explorer-body">
        <SplitView side={side}>
          <List nav={nav} state={state} widths={shown.widths} listing={listing} rows={rows} opts={opts} sel={sel} pick={(name, e) => setSel((s) => pickSelection(s, order, name, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }))} clear={() => setSel(NO_SELECTION)} open={open} />
        </SplitView>
        <div class="explorer-splitter" title="ドラッグで幅を変える" onPointerDown={(e) => dragX(e, shown.side, nav.setSide)} />
        {preview && (
          <>
            {/* 左へ引くと欄が広がるので、幅を負の値にして差を受ける。開始の値は、窓が狭くて縮んでいるときのために実際の幅を使う。 */}
            <div class="explorer-preview-splitter" title="ドラッグで幅を変える" onPointerDown={(e) => dragX(e, -((e.currentTarget.nextElementSibling as HTMLElement).offsetWidth), (w) => nav.setPreview(-w))} />
            <Preview files={ctx.host.files} path={target && joinPath(state.path, target.name)} entry={target} name={target && displayName(target, opts.showExtensions)} selected={sel.names.size} tick={tick} />
          </>
        )}
      </div>
      <StatusBar fields={[{ text: status.count, fill: true }, { text: status.size, width: 110 }]} />
      {dialog === 'options' && <OptionsDialog ctx={ctx} opts={opts} preview={preview} onClose={() => setDialog(undefined)} />}
      {dialog === 'about' && <AboutDialog onClose={() => setDialog(undefined)} />}
    </div>
  );
};

export const explorerApp: AppModule<typeof manifest, ExplorerState> = {
  manifest,
  migrate: migrateState,
  mount: (el, ctx) => {
    el.classList.add('explorer');
    const nav = createNav(ctx.state ?? initialState(ctx.intent.target ?? ''));
    // 開き直しでいまのフォルダに戻れるよう target に、窓の見出しとタスクバーのために title に、移るたびに入れる。
    const publish = (s: ExplorerState): void => ctx.setIntent({ action: 'view', type: manifest.id, target: s.path, title: folderTitle(s.path) });
    if (nav.get().path) publish(nav.get());
    ctx.register(nav.subscribe(publish));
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

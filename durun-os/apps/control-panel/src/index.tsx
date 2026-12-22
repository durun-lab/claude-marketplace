// コントロールパネル。エクスプローラー型の窓（メニュー・ツールバー・アドレス・左の作業ウィンドウ・ステータス）に、分野のアイコン → 項目を出す。項目の部品はスキーマから作る。
import { render } from 'preact';
import './style.css';
import { useEffect, useState } from 'preact/hooks';
import {
  AddressBar,
  type AppModule,
  type AuthHost,
  type AuthManage,
  type BindingsHost,
  defineApp,
  Heading,
  IconGrid,
  IconItem,
  LinkButton,
  MenuBar,
  type Intent,
  type SessionsControl,
  type SessionsHost,
  type SettingCategory, type SettingSchema,
  type SettingsHost,
  SplitView,
  StatusBar,
  TaskBox,
  Toolbar,
} from '@durun-os/sdk';
import { ACCOUNT_HELP, AccountsSection } from './accounts.tsx';
import { AuthSection } from './auth.tsx';
import { BINDING_HELP } from './bindingForm.tsx';
import { BindingsSection } from './bindings.tsx';
import { Field } from './fields.tsx';

const manifest = defineApp({ id: 'control-panel', title: 'コントロール パネル', icon: '🛠️', capabilities: ['settings', 'storage', 'auth', 'auth.manage', 'bindings', 'sessions', 'sessions.control', 'open'], stateVersion: 1, defaultSize: [640, 460],
  commands: [{ id: 'back', title: '分野から戻る', args: [] }],
});

const ROOT = 'コントロール パネル';

/** 設定のスキーマに載らない分野。項目は部品ではなく、秘密の一覧と登録の欄になる。 */
const AUTH_CATEGORY: SettingCategory = { id: 'auth', title: '認証情報', icon: '🔑' };

/** 割り当ても、項目ではなく一覧と編集の欄になる。 */
const BINDINGS_CATEGORY: SettingCategory = { id: 'bindings', title: '割り当て', icon: '⌨️' };

/** Claude のアカウントの一覧と、足す・ログイン・外す操作。 */
const ACCOUNTS_CATEGORY: SettingCategory = { id: 'accounts', title: 'アカウント', icon: '👤' };

/** classic は全部の項目をカテゴリの見出しで区切って 1 枚に並べる表示。 */
type PanelState = { view: 'category' | 'classic'; category?: string };

const createModel = (initial: PanelState, save: (s: PanelState) => void) => {
  let s = initial;
  const subs = new Set<() => void>();
  const set = (next: PanelState): void => {
    s = next;
    save(s);
    for (const fn of subs) fn();
  };
  return {
    get: () => s,
    subscribe: (fn: () => void) => (subs.add(fn), () => void subs.delete(fn)),
    open: (category: string) => set({ view: 'category', category }),
    home: () => set({ view: 'category' }),
    setView: (view: PanelState['view']) => set({ view }),
  };
};
type Model = ReturnType<typeof createModel>;

const useTick = (subscribe: (fn: () => void) => () => void): void => {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);
};

type Host = { settings: SettingsHost; auth: AuthHost & AuthManage; bindings: BindingsHost; sessions: SessionsHost & SessionsControl; open: (intent: Intent) => void };

const categoriesOf = (host: Host): SettingCategory[] => [...host.settings.categories(), BINDINGS_CATEGORY, ACCOUNTS_CATEGORY, AUTH_CATEGORY];

type OnActive = (key: string | undefined) => void;

const shownSchemas = (host: Host): SettingSchema[] => host.settings.schemas().filter((s) => !s.hidden);

const Fields = ({ host, category, onActive }: { host: Host; category: string; onActive: OnActive }) =>
  category === AUTH_CATEGORY.id ? (
    <AuthSection auth={host.auth} />
  ) : category === BINDINGS_CATEGORY.id ? (
    <BindingsSection bindings={host.bindings} onActive={onActive} />
  ) : category === ACCOUNTS_CATEGORY.id ? (
    <AccountsSection sessions={host.sessions} open={host.open} onActive={onActive} />
  ) : (
    <div class="control-panel-fields">
      {shownSchemas(host)
        .filter((s) => s.category === category)
        .map((s) => (
          <Field key={s.key} schema={s} settings={host.settings} onActive={onActive} />
        ))}
    </div>
  );

const Home = ({ categories, model }: { categories: SettingCategory[]; model: Model }) => (
  <IconGrid>
    {categories.map((c) => (
      <IconItem key={c.id} icon={c.icon} label={c.title} onClick={() => model.open(c.id)} />
    ))}
  </IconGrid>
);

const Body = ({ host, model, onActive }: { host: Host; model: Model; onActive: OnActive }) => {
  const s = model.get();
  const categories = categoriesOf(host);
  if (s.view === 'classic') {
    return (
      <>
        {categories.map((c) => (
          <section key={c.id} class="control-panel-section">
            <Heading level={2} icon={c.icon}>
              {c.title}
            </Heading>
            <Fields host={host} category={c.id} onActive={onActive} />
          </section>
        ))}
      </>
    );
  }
  const cat = categories.find((c) => c.id === s.category);
  if (!cat) return <Home categories={categories} model={model} />;
  return (
    <>
      <Heading icon={cat.icon}>{cat.title}</Heading>
      <Fields host={host} category={cat.id} onActive={onActive} />
    </>
  );
};

type Help = { title: string; help?: string };

/** 操作中の項目のヘルプ。何も操作していないか、help を持たない項目なら出さない。 */
const HelpBox = ({ item }: { item?: Help }) =>
  item?.help ? (
    <TaskBox title={item.title}>
      <p class="ui-taskbox-text">{item.help}</p>
    </TaskBox>
  ) : null;

const SidePane = ({ host, model, current, active }: { host: Host; model: Model; current?: SettingCategory; active?: Help }) => {
  const classic = model.get().view === 'classic';
  return (
    <>
      <HelpBox item={active} />
      <TaskBox title={ROOT}>
        <LinkButton onClick={() => model.setView(classic ? 'category' : 'classic')}>{classic ? 'カテゴリの表示に切り替える' : 'クラシック表示に切り替える'}</LinkButton>
      </TaskBox>
      {!classic && current && (
        <TaskBox title="関連項目">
          {categoriesOf(host)
            .filter((c) => c.id !== current.id)
            .map((c) => (
              <LinkButton key={c.id} onClick={() => model.open(c.id)}>
                {c.icon} {c.title}
              </LinkButton>
            ))}
        </TaskBox>
      )}
    </>
  );
};

const View = ({ host, model }: { host: Host; model: Model }) => {
  useTick(model.subscribe);
  useTick(host.settings.onChange);
  useTick(host.bindings.onChange);
  const s = model.get();
  const categories = categoriesOf(host);
  const cat = categories.find((c) => c.id === s.category);
  const classic = s.view === 'classic';
  const [activeKey, onActive] = useState<string | undefined>();
  // 見えていない分野の項目のヘルプは出さない（分野を移ると行ごと消え、focusout が来ないため）。
  const helps = [...shownSchemas(host), ...BINDING_HELP.map((h) => ({ ...h, category: BINDINGS_CATEGORY.id })), ...ACCOUNT_HELP.map((h) => ({ ...h, category: ACCOUNTS_CATEGORY.id }))];
  const active = helps.find((x) => x.key === activeKey && (classic || x.category === cat?.id));
  const count = classic ? shownSchemas(host).length : cat?.id === BINDINGS_CATEGORY.id ? host.bindings.rows().filter((r) => !r.removed).length : cat ? shownSchemas(host).filter((x) => x.category === cat.id).length : categories.length;
  const unit = classic ? '件の設定' : cat?.id === BINDINGS_CATEGORY.id ? '件の割り当て' : cat ? '件の設定' : '個のオブジェクト';
  return (
    <div class="control-panel">
      <MenuBar
        menus={[
          {
            label: '表示(V)',
            items: [
              { label: 'カテゴリの表示', radio: true, checked: !classic, onSelect: () => model.setView('category') },
              { label: 'クラシック表示', radio: true, checked: classic, onSelect: () => model.setView('classic') },
            ],
          },
          { label: '移動(G)', items: [{ label: ROOT, onSelect: model.home }, 'sep', ...categories.map((c) => ({ label: c.title, icon: c.icon, onSelect: () => model.open(c.id) }))] },
        ]}
      />
      <Toolbar items={[{ id: 'back', icon: '←', label: '戻る', disabled: classic || !cat, onClick: model.home }]} />
      <AddressBar label="アドレス" value={!classic && cat ? `${ROOT} › ${cat.title}` : ROOT} />
      <SplitView side={<SidePane host={host} model={model} current={cat} active={active} />}>
        <Body host={host} model={model} onActive={onActive} />
      </SplitView>
      <StatusBar fields={[{ text: !classic && (cat?.id === AUTH_CATEGORY.id || cat?.id === ACCOUNTS_CATEGORY.id) ? cat.title : `${count} ${unit}`, fill: true }]} />
    </div>
  );
};

export const controlPanelApp: AppModule<typeof manifest, PanelState> = {
  manifest,
  mount: (el, ctx) => {
    const model = createModel(ctx.state ?? { view: 'category' }, ctx.host.storage.save);
    render(<View host={ctx.host} model={model} />, el);
    model.subscribe(ctx.statesChanged);
    const canBack = (): boolean => model.get().view === 'category' && !!model.get().category;
    // 戻るは分野の画面からコントロール パネルのトップへ。トップでは効かせない。
    const back = (): boolean => {
      if (!canBack()) return false;
      model.home();
      return true;
    };
    return { suspend: () => model.get(), dispose: () => render(null, el), commands: { back }, states: { back: () => ({ on: canBack() }) } };
  },
};

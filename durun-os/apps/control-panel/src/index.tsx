// コントロールパネル。エクスプローラー型の窓（メニュー・ツールバー・アドレス・左の作業ウィンドウ・ステータス）に、分野のアイコン → 項目を出す。項目の部品はスキーマから作る。
import { render } from 'preact';
import './style.css';
import { useEffect, useState } from 'preact/hooks';
import {
  AddressBar,
  type AppModule,
  defineApp,
  Heading,
  IconGrid,
  IconItem,
  LinkButton,
  MenuBar,
  type SettingCategory,
  type SettingsHost,
  SplitView,
  StatusBar,
  TaskBox,
  Toolbar,
} from '@durun-os/sdk';
import { Field } from './fields.tsx';

const manifest = defineApp({ id: 'control-panel', title: 'コントロール パネル', icon: '🛠️', capabilities: ['settings', 'storage'], stateVersion: 1, defaultSize: [640, 460],
  commands: [{ id: 'back', title: '分野から戻る', args: [] }],
});

const ROOT = 'コントロール パネル';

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

const useTick = (subscribe: (fn: () => void) => void): void => {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);
};

const Fields = ({ settings, category }: { settings: SettingsHost; category: string }) => (
  <div class="control-panel-fields">
    {settings
      .schemas()
      .filter((s) => s.category === category)
      .map((s) => (
        <Field key={s.key} schema={s} settings={settings} />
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

const Body = ({ settings, model }: { settings: SettingsHost; model: Model }) => {
  const s = model.get();
  const categories = settings.categories();
  if (s.view === 'classic') {
    return (
      <>
        {categories.map((c) => (
          <section key={c.id} class="control-panel-section">
            <Heading level={2} icon={c.icon}>
              {c.title}
            </Heading>
            <Fields settings={settings} category={c.id} />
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
      <Fields settings={settings} category={cat.id} />
    </>
  );
};

const SidePane = ({ settings, model, current }: { settings: SettingsHost; model: Model; current?: SettingCategory }) => {
  const classic = model.get().view === 'classic';
  return (
    <>
      <TaskBox title={ROOT}>
        <LinkButton onClick={() => model.setView(classic ? 'category' : 'classic')}>{classic ? 'カテゴリの表示に切り替える' : 'クラシック表示に切り替える'}</LinkButton>
      </TaskBox>
      {!classic && current && (
        <TaskBox title="関連項目">
          {settings
            .categories()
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

const View = ({ settings, model }: { settings: SettingsHost; model: Model }) => {
  useTick(model.subscribe);
  useTick(settings.onChange);
  const s = model.get();
  const categories = settings.categories();
  const cat = categories.find((c) => c.id === s.category);
  const classic = s.view === 'classic';
  const count = classic ? settings.schemas().length : cat ? settings.schemas().filter((x) => x.category === cat.id).length : categories.length;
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
      <SplitView side={<SidePane settings={settings} model={model} current={cat} />}>
        <Body settings={settings} model={model} />
      </SplitView>
      <StatusBar fields={[{ text: `${count} ${classic || cat ? '件の設定' : '個のオブジェクト'}`, fill: true }]} />
    </div>
  );
};

export const controlPanelApp: AppModule<typeof manifest, PanelState> = {
  manifest,
  mount: (el, ctx) => {
    const model = createModel(ctx.state ?? { view: 'category' }, ctx.host.storage.save);
    render(<View settings={ctx.host.settings} model={model} />, el);
    // 戻るは分野の画面からコントロール パネルのトップへ。トップでは効かせない。
    const back = (): boolean => {
      const s = model.get();
      if (s.view !== 'category' || !s.category) return false;
      model.home();
      return true;
    };
    return { suspend: () => model.get(), dispose: () => render(null, el), commands: { back } };
  },
};

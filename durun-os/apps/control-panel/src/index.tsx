// コントロールパネル。XP のカテゴリの表示（分野を選ぶ → 項目）に倣い、項目の部品はスキーマから作る。
import { render } from 'preact';
import './style.css';
import { useEffect, useState } from 'preact/hooks';
import { type AppModule, defineApp, type SettingCategory, type SettingsHost } from '@durun-os/sdk';
import { Field } from './fields.tsx';

const manifest = defineApp({ id: 'control-panel', title: 'コントロール パネル', icon: '🛠️', capabilities: ['settings', 'storage'], stateVersion: 1, defaultSize: [640, 460] });

/** classic は XP のクラシック表示に当たり、全部の項目をカテゴリの見出しで区切って 1 枚に並べる。 */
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
    toggleView: () => set({ view: s.view === 'classic' ? 'category' : 'classic' }),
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
  <>
    <h1 class="control-panel-h1">作業する分野を選びます</h1>
    <div class="control-panel-cats">
      {categories.map((c) => (
        <button type="button" key={c.id} class="control-panel-cat" onClick={() => model.open(c.id)}>
          <span class="control-panel-cat-icon">{c.icon}</span>
          <span>
            <span class="control-panel-cat-title">{c.title}</span>
            <small>{c.description}</small>
          </span>
        </button>
      ))}
    </div>
  </>
);

const Body = ({ settings, model }: { settings: SettingsHost; model: Model }) => {
  const s = model.get();
  const categories = settings.categories();
  if (s.view === 'classic') {
    return (
      <>
        {categories.map((c) => (
          <section key={c.id} class="control-panel-section">
            <h2 class="control-panel-h2">
              {c.icon} {c.title}
            </h2>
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
      <h1 class="control-panel-h1">
        <span class="control-panel-h1-icon">{cat.icon}</span> {cat.title}
      </h1>
      <p class="control-panel-lead">{cat.description}</p>
      <Fields settings={settings} category={cat.id} />
    </>
  );
};

const View = ({ settings, model }: { settings: SettingsHost; model: Model }) => {
  useTick(model.subscribe);
  useTick(settings.onChange);
  const s = model.get();
  const cat = settings.categories().find((c) => c.id === s.category);
  return (
    <div class="control-panel">
      <div class="control-panel-bar">
        <button type="button" class="control-panel-back" disabled={s.view === 'classic' || !cat} onClick={model.home}>
          ← 戻る
        </button>
        <span class="control-panel-path">
          <button type="button" class="control-panel-link" onClick={model.home}>
            コントロール パネル
          </button>
          {s.view === 'category' && cat && <> › {cat.title}</>}
        </span>
      </div>
      <div class="control-panel-main">
        <aside class="control-panel-side">
          <div class="control-panel-box">
            <div class="control-panel-box-head">コントロール パネル</div>
            <button type="button" class="control-panel-link" onClick={model.toggleView}>
              {s.view === 'classic' ? 'カテゴリの表示に切り替える' : 'クラシック表示に切り替える'}
            </button>
          </div>
          {s.view === 'category' && cat && (
            <div class="control-panel-box">
              <div class="control-panel-box-head">ほかの分野</div>
              {settings
                .categories()
                .filter((c) => c.id !== cat.id)
                .map((c) => (
                  <button type="button" key={c.id} class="control-panel-link" onClick={() => model.open(c.id)}>
                    {c.icon} {c.title}
                  </button>
                ))}
            </div>
          )}
        </aside>
        <main class="control-panel-content">
          <Body settings={settings} model={model} />
        </main>
      </div>
    </div>
  );
};

export const controlPanelApp: AppModule<typeof manifest, PanelState> = {
  manifest,
  mount: (el, ctx) => {
    const model = createModel(ctx.state ?? { view: 'category' }, ctx.host.storage.save);
    render(<View settings={ctx.host.settings} model={model} />, el);
    return { suspend: () => model.get(), dispose: () => render(null, el) };
  },
};

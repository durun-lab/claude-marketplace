// 開発のときだけ。ホストが作り直したアプリの ESM を import し、動いている葉を新しい版へ差し替える。
import type { AppModule } from '@durun-os/sdk';
import { setting } from './settingsClient.ts';
import { appOf, flushLeaves, registerApp, replaceApp } from './apps.ts';
import type { DevApp, DevInfo, ShellApi } from './types.ts';

export type DevDeps = {
  /** URL のモジュールを読み込む。テストで差し替える。 */
  importModule: (url: string) => Promise<Record<string, unknown>>;
  /** アプリの CSS を差し替える。css が偽なら外す。 */
  applyStyle: (app: DevApp) => void;
};

const isAppModule = (v: unknown): v is AppModule => !!v && typeof v === 'object' && 'manifest' in v && 'mount' in v;

const defaultDeps: DevDeps = {
  importModule: (url) => import(/* @vite-ignore */ url) as Promise<Record<string, unknown>>,
  applyStyle: (app) => {
    const sel = `link[data-app-style="${app.id}"]`;
    const old = document.head.querySelector<HTMLLinkElement>(sel);
    if (!app.css) return void old?.remove();
    const link = old ?? Object.assign(document.createElement('link'), { rel: 'stylesheet' });
    link.dataset.appStyle = app.id;
    link.href = `/apps/${app.id}/index.css?v=${app.version}`;
    if (!old) document.head.append(link);
  },
};

/** 版ごとに URL を変える。ESM は同じ URL を読み直さないので、?v= で新しい版を取る。 */
export const appUrl = (app: DevApp): string => `/apps/${app.id}/index.js?v=${app.version}`;

/** ビルドした ESM から AppModule（manifest と mount を持つ export）を取り出す。 */
export const loadDevApp = async (app: DevApp, deps: DevDeps = defaultDeps): Promise<AppModule> => {
  const mod = Object.values(await deps.importModule(appUrl(app))).find(isAppModule);
  if (!mod) throw new Error(`アプリ ${app.id} のビルドに AppModule がありません`);
  deps.applyStyle(app);
  return mod;
};

/** 起動のとき、ビルド済みの全部のアプリを読む。 */
export const loadDevApps = (info: DevInfo, deps: DevDeps = defaultDeps): Promise<AppModule[]> => Promise.all(info.apps.map((a) => loadDevApp(a, deps)));

/**
 * 差し替えの通知を聞く。通知は 1 つずつ順に処理する。
 * 宣言（コマンド・設定・イベント）が変わったアプリは、起動のときに 1 度だけ宣言する仕組みなので差し替えず、画面を作り直す。
 * 差し替えの回数が reloadLimit に達したときも、溜まった古い版を捨てるために画面を作り直す。
 * 画面を作り直す前に葉の保存値を書き、作り直した画面は最新のビルドから開く。
 */
export const startDevReload = (dev: ShellApi['dev'], info: DevInfo, deps: DevDeps = defaultDeps): void => {
  let swaps = 0;
  let chain: Promise<void> = Promise.resolve();
  const recycle = (): void => {
    flushLeaves();
    dev.recycle();
  };
  const handle = async (app: DevApp): Promise<void> => {
    let mod: AppModule;
    try {
      mod = await loadDevApp(app, deps);
    } catch (e) {
      // 構文エラーなどで読めない版は捨てる。動いている版を残し、直した版が来たら替える。
      console.error(`アプリ ${app.id} の新しい版を読めません`, e);
      return;
    }
    const old = appOf(mod.manifest.id);
    swaps++;
    if (old && JSON.stringify(old.manifest) !== JSON.stringify(mod.manifest)) return recycle();
    if (old) replaceApp(mod);
    else registerApp(mod);
    if (swaps >= (info.reloadLimit ?? Number(setting('debug.reloadAfterSwaps')))) recycle();
  };
  dev.onAppBuilt((app) => {
    chain = chain.then(() => handle(app));
  });
};

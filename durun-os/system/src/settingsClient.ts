// 設定の画面側の写し。メインから届いた値を持ち、シェルとアプリに読ませる。書くときはメインへ頼む。
import type { AppManifest, SettingCategory, SettingSchema, SettingsHost, SettingValue } from '@durun-os/sdk';
import { categoriesOf, collectSchemas, emptySettings, imageUrlOf, type SettingsDoc, valueOf } from './settings.ts';
import { subscription } from './subscription.ts';

let schemas = new Map<string, SettingSchema>();
let categories: SettingCategory[] = [];
let doc: SettingsDoc = emptySettings();
const listeners = new Set<() => void>();

/** 載せたアプリの項目を集め、メインへ知らせて、値の配信を受ける。 */
export const startSettings = (initial: SettingsDoc, manifests: readonly AppManifest[]): void => {
  const set = collectSchemas(manifests);
  for (const e of set.errors) console.error(`設定の項目を落としました: ${e}`);
  schemas = set.schemas;
  categories = categoriesOf(schemas, manifests);
  doc = initial;
  window.shell.settings.declare(manifests.map((m) => ({ id: m.id, settings: m.settings })));
  window.shell.settings.onChange((next) => {
    doc = next;
    for (const fn of listeners) fn();
  });
};

export const setting = (key: string): SettingValue | undefined => valueOf(schemas, doc.values, key);

/** 値が変わったら呼ぶ。戻り値で解除する。 */
export const onSettings = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** image 型の項目の画像の URL。画像なしなら undefined。 */
export const imageUrl = (key: string): string | undefined => {
  const name = setting(key);
  return typeof name === 'string' && name ? imageUrlOf(key, name) : undefined;
};

export const settingsHost = (register: (dispose: () => void) => void): SettingsHost => ({
  schemas: () => [...schemas.values()],
  categories: () => categories,
  get: setting,
  changed: (key) => schemas.has(key) && setting(key) !== schemas.get(key)?.default,
  set: (key, value) => window.shell.settings.set(key, value),
  reset: (key) => window.shell.settings.reset(key),
  setImage: async (key, file) => void (await window.shell.settings.setImage(key, file.type, await file.arrayBuffer())),
  setImageUrl: (key, url) => window.shell.settings.setImageUrl(key, url),
  imageUrl,
  onChange: (fn) => subscription(register, onSettings(fn)),
});

// 設定の受け皿。スキーマの検証、既定値への戻し、保存する形の読み替えを素の TS で持つ。メインと画面の両方が同じ関数を使う。
import type { AppManifest, SettingCategory, SettingSchema, SettingValue } from '@durun-os/sdk';

/** 保存する形。値は既定から変えた項目だけを持つ（VS Code の settings.json と同じく、既定値は書かない）。 */
export type SettingsDoc = { version: 1; values: Record<string, unknown> };

export const emptySettings = (): SettingsDoc => ({ version: 1, values: {} });

export const SYSTEM_CATEGORIES: readonly SettingCategory[] = [
  { id: 'appearance', title: '画面', icon: '🎨' },
  { id: 'windows', title: 'ウィンドウ', icon: '🪟' },
  { id: 'devices', title: '入力機器', icon: '🎛️' },
];

// 名前は XP のプロパティのダイアログと同じく短い項目名にする。説明が要る項目は名前を直す。
export const SYSTEM_SETTINGS: readonly SettingSchema[] = [
  { key: 'appearance.wallpaper', type: 'image', title: '壁紙', category: 'appearance', default: '' },
  {
    key: 'appearance.wallpaperMode',
    type: 'enum',
    title: '表示',
    category: 'appearance',
    default: 'center',
    options: [
      { value: 'center', label: '中央' },
      { value: 'tile', label: '並べる' },
      { value: 'stretch', label: '拡大' },
    ],
  },
  {
    key: 'appearance.skin',
    type: 'enum',
    title: 'スキン',
    category: 'appearance',
    default: 'xp',
    options: [
      { value: 'xp', label: 'Windows XP' },
      { value: '98', label: 'Windows 98' },
    ],
  },
  {
    key: 'windows.fitOnResize',
    type: 'boolean',
    title: '整列した窓を大きさに追従させる',
    category: 'windows',
    default: true,
  },
  {
    key: 'windows.tearOffRatio',
    type: 'number',
    title: '切り離すはみ出しの割合',
    category: 'windows',
    default: 0.5,
    min: 0.4,
    max: 0.95,
    step: 0.05,
  },
  {
    key: 'windows.suspendAfterMinutes',
    type: 'number',
    title: '裏の窓を休ませるまで（分）',
    category: 'windows',
    default: 5,
    min: 1,
    max: 120,
    step: 1,
  },
  {
    key: 'devices.midi',
    type: 'boolean',
    title: 'MIDI',
    category: 'devices',
    default: false,
  },
  {
    key: 'devices.oscPort',
    type: 'number',
    title: 'OSC のポート',
    category: 'devices',
    default: 0,
    min: 0,
    max: 65535,
    step: 1,
  },
  {
    key: 'devices.oscScope',
    type: 'enum',
    title: 'OSC の受信元',
    category: 'devices',
    default: 'local',
    options: [
      { value: 'local', label: 'この PC' },
      { value: 'lan', label: 'LAN' },
    ],
  },
];

/** 壁紙にできる画像の種類と、保存するときの拡張子。SVG は、開かれると中のスクリプトが動くので受けない。 */
export const IMAGE_TYPES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
/** 保存した画像の名前。メインが付ける「時刻.拡張子」だけを受ける。パスの区切りを通さないため。 */
const IMAGE_NAME = new RegExp(String.raw`^\d+\.(${Object.values(IMAGE_TYPES).join('|')})$`);
export const isImageName = (v: unknown): v is string => typeof v === 'string' && IMAGE_NAME.test(v);

/** 保存した画像を画面から読む URL。名前を変えるたびに URL が変わるので、読み直しが要らない。 */
export const imageUrlOf = (key: string, name: string): string | undefined => (isImageName(name) ? `app://shell/images/${key}/${name}` : undefined);

const KEY = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/** 値がスキーマの型と範囲に合うか。 */
export const fits = (s: SettingSchema, v: unknown): v is SettingValue => {
  switch (s.type) {
    case 'boolean':
      return typeof v === 'boolean';
    case 'string':
      return typeof v === 'string';
    case 'image':
      return v === '' || isImageName(v);
    case 'enum':
      return typeof v === 'string' && s.options.some((o) => o.value === v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) && (s.min === undefined || v >= s.min) && (s.max === undefined || v <= s.max);
  }
};

/** スキーマ 1 つの誤り。owner はアプリの id で、システムの項目なら undefined。 */
export const schemaError = (s: SettingSchema, owner?: string): string | undefined => {
  if (!KEY.test(s.key)) return `${s.key}: キーは「範囲.名前」の形にする`;
  if (owner && !s.key.startsWith(`${owner}.`)) return `${s.key}: アプリ ${owner} の項目は「${owner}.」で始める`;
  if (!s.title) return `${s.key}: 名前が無い`;
  const category = s.category ?? owner;
  if (!category) return `${s.key}: カテゴリが無い`;
  if (category !== owner && !SYSTEM_CATEGORIES.some((c) => c.id === category)) return `${s.key}: カテゴリ ${category} が無い`;
  if (s.type === 'enum' && !s.options.length) return `${s.key}: 選択肢が無い`;
  if (s.type === 'number' && s.min !== undefined && s.max !== undefined && s.min > s.max) return `${s.key}: min が max より大きい`;
  if (!fits(s, s.default as unknown)) return `${s.key}: 既定値が型か範囲に合わない`;
  return undefined;
};

export type SchemaSet = { schemas: Map<string, SettingSchema>; errors: string[] };

/** システムの項目と、アプリのマニフェストの項目を集める。誤った項目と重なったキーは落とし、理由を errors に返す。 */
export const collectSchemas = (manifests: readonly Pick<AppManifest, 'id' | 'settings'>[], system: readonly SettingSchema[] = SYSTEM_SETTINGS): SchemaSet => {
  const schemas = new Map<string, SettingSchema>();
  const errors: string[] = [];
  const add = (s: SettingSchema, owner?: string): void => {
    const why = schemaError(s, owner) ?? (schemas.has(s.key) ? `${s.key}: キーが重なっている` : undefined);
    if (why) errors.push(why);
    else schemas.set(s.key, owner && !s.category ? { ...s, category: owner } : s);
  };
  for (const s of system) add(s);
  for (const m of manifests) for (const s of m.settings ?? []) add(s, m.id);
  return { schemas, errors };
};

/** 保存値を読む。未設定や型の合わない値は既定値に戻す。スキーマに無いキーは undefined。 */
export const valueOf = (schemas: ReadonlyMap<string, SettingSchema>, values: Record<string, unknown>, key: string): SettingValue | undefined => {
  const s = schemas.get(key);
  if (!s) return undefined;
  const v = values[key];
  return fits(s, v) ? v : s.default;
};

/** 値を書いた後の保存値。スキーマに無いキーや型の合わない値なら undefined を返し、書かない。既定値と同じなら消す。 */
export const writeSetting = (doc: SettingsDoc, schemas: ReadonlyMap<string, SettingSchema>, key: string, value: unknown): SettingsDoc | undefined => {
  const s = schemas.get(key);
  if (!s || !fits(s, value)) return undefined;
  const values = { ...doc.values };
  if (value === s.default) delete values[key];
  else values[key] = value;
  return { ...doc, values };
};

export const resetSetting = (doc: SettingsDoc, key: string): SettingsDoc => {
  if (!(key in doc.values)) return doc;
  const values = { ...doc.values };
  delete values[key];
  return { ...doc, values };
};

/**
 * ファイルから読んだ値を今の形に読み替える。読めない形は空にする。
 * スキーマに無いキーは残す。アプリを外している間に、そのアプリの設定を失わないため（VS Code と同じ）。
 */
export const migrateSettings = (raw: unknown): SettingsDoc => {
  if (!raw || typeof raw !== 'object') return emptySettings();
  const r = raw as { version?: unknown; values?: unknown };
  if (r.version !== 1 || !r.values || typeof r.values !== 'object' || Array.isArray(r.values)) return emptySettings();
  return { version: 1, values: { ...(r.values as Record<string, unknown>) } };
};

/** 項目のあるカテゴリだけを、システムのカテゴリ、アプリのカテゴリの順に並べる。アプリのカテゴリはアプリの名前とアイコンを使う。 */
export const categoriesOf = (schemas: ReadonlyMap<string, SettingSchema>, manifests: readonly Pick<AppManifest, 'id' | 'title' | 'icon'>[]): SettingCategory[] => {
  const used = new Set([...schemas.values()].map((s) => s.category));
  const own: SettingCategory[] = manifests.map((m) => ({ id: m.id, title: m.title, icon: m.icon }));
  return [...SYSTEM_CATEGORIES, ...own].filter((c) => used.has(c.id));
};

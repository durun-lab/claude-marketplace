// 設定の受け皿。スキーマの検証、既定値への戻し、保存する形の読み替えを素の TS で持つ。メインと画面の両方が同じ関数を使う。
import type { AppManifest, SettingCategory, SettingSchema, SettingValue } from '@durun-os/sdk';

/** 保存する形。値は既定から変えた項目だけを持つ（VS Code の settings.json と同じく、既定値は書かない）。 */
export type SettingsDoc = { version: 2; values: Record<string, unknown> };

export const emptySettings = (): SettingsDoc => ({ version: 2, values: {} });

export const SYSTEM_CATEGORIES: readonly SettingCategory[] = [
  { id: 'appearance', title: '画面', icon: '🎨' },
  { id: 'windows', title: 'ウィンドウ', icon: '🪟' },
  { id: 'mouse', title: 'マウス', icon: '🖱️' },
  { id: 'devices', title: '入力機器', icon: '🎛️' },
  { id: 'conversations', title: '会話', icon: '🗨️' },
  { id: 'notify', title: '通知', icon: '🔔' },
  { id: 'debug', title: 'デバッグ', icon: '⚙️' },
];

// 項目名は機能の名前（名詞）にし、時間・回数・割合は値の側に unit で出す（iPhone の「自動ロック 1 分」と同じ）。説明は help に書き、左の欄に出す。
export const SYSTEM_SETTINGS: readonly SettingSchema[] = [
  {
    key: 'appearance.wallpaper',
    type: 'image',
    title: '壁紙',
    category: 'appearance',
    help: 'デスクトップの背景の画像。PC のファイルか、https の画像の URL から取り込む。「なし」で画像を外す。',
    default: '',
  },
  {
    key: 'appearance.wallpaperMode',
    type: 'enum',
    title: '表示',
    category: 'appearance',
    help: '壁紙の置き方。「中央」は元の大きさで真ん中に、「並べる」は敷き詰め、「拡大」は画面いっぱいに引き伸ばす。',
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
    help: 'ウィンドウやボタンの見た目を、Windows XP か Windows 98 に切り替える。',
    default: 'xp',
    options: [
      { value: 'xp', label: 'Windows XP' },
      { value: '98', label: 'Windows 98' },
    ],
  },
  {
    key: 'mouse.primaryButton',
    type: 'enum',
    title: '主ボタン',
    category: 'mouse',
    help: '窓を掴んで整列するボタン。もう一方のボタンで掴むと整列せずそのまま動かし、短く押すとメニューを出す。',
    default: 'left',
    options: [
      { value: 'left', label: '左' },
      { value: 'right', label: '右' },
    ],
  },
  {
    key: 'windows.fitOnResize',
    type: 'boolean',
    title: '整列の追従',
    category: 'windows',
    help: '整列した窓を、ホストの窓の大きさに合わせて広げたり縮めたりする。切ると、整列した窓の大きさは変わらない。',
    default: true,
  },
  {
    key: 'windows.tearOffThreshold',
    type: 'number',
    title: '切り離しのしきい値',
    category: 'windows',
    help: '窓を画面の外へこの割合以上はみ出させると、OS の別の窓として切り離す。',
    default: 50,
    min: 40,
    max: 95,
    step: 5,
    unit: '%',
  },
  {
    key: 'windows.suspendAfterMinutes',
    type: 'number',
    title: '自動休止',
    category: 'windows',
    help: '裏に回った窓がこの時間使われないと、休ませてメモリを空ける。休んだ窓は、開くと元の状態で再開する。',
    default: 5,
    min: 1,
    max: 120,
    step: 1,
    unit: '分',
  },
  {
    key: 'devices.midi',
    type: 'boolean',
    title: 'MIDI',
    category: 'devices',
    help: 'MIDI 機器からの入力を受け付け、割り当てたコマンドを呼ぶ。',
    default: false,
  },
  {
    key: 'devices.oscPort',
    type: 'number',
    title: 'OSC のポート',
    category: 'devices',
    help: 'OSC を受け取る UDP のポート番号。0 にすると受け取らない。',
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
    help: 'OSC を受け取る相手。「この PC」はこの PC の中だけ、「LAN」は同じネットワークの機器からも受け取る。',
    default: 'local',
    options: [
      { value: 'local', label: 'この PC' },
      { value: 'lan', label: 'LAN' },
    ],
  },
  {
    key: 'devices.oscReply',
    type: 'string',
    title: 'OSC の送り先',
    category: 'devices',
    help: 'コマンドの状態を、割り当てた OSC のアドレスへ送り返す相手。「192.168.1.20:9000」のように、アドレスとポート番号を書く。空にすると送らない。',
    default: '',
  },
  {
    key: 'conversations.addDepth',
    type: 'number',
    title: '追加の深さ',
    category: 'conversations',
    help: '会話が会話を足せる段の数。1 なら、自分で始めた会話だけが足せる。2 なら、足された会話もさらに 1 段足せる。0 にすると、会話は会話を足せない。引き継ぎは段に数えない。',
    default: 2,
    min: 0,
    max: 10,
    step: 1,
    unit: '段',
  },
  {
    key: 'conversations.maxRunning',
    type: 'number',
    title: '同時に動く数',
    category: 'conversations',
    help: '1 つのコンテキストで動いているか待機中の会話がこの数に達すると、会話は会話を足せない。自分で始める会話には掛からない。',
    default: 8,
    min: 1,
    max: 50,
    step: 1,
    unit: '件',
  },
  {
    key: 'notify.desktop',
    type: 'enum',
    title: 'OS の通知',
    category: 'notify',
    help: '会話の返答が終わったときと、許可や質問の答えを待つときに OS の通知を出す。「見ていないとき」は、その会話の窓を手前に出して durun-os を操作している間は出さない。通知を押すと、その会話の窓へ移る。',
    default: 'unseen',
    options: [
      { value: 'unseen', label: '見ていないとき' },
      { value: 'always', label: 'いつも' },
      { value: 'off', label: '出さない' },
    ],
  },
  {
    key: 'notify.flash',
    type: 'boolean',
    title: 'タスクバーの点滅',
    category: 'notify',
    help: '知らせた会話を見るまで、タスクバーのボタンを点滅させる。durun-os が裏にあるときは、OS のタスクバーも点滅させる。',
    default: true,
  },
  {
    key: 'debug.reloadAfterSwaps',
    type: 'number',
    title: '自動再読み込み',
    category: 'debug',
    help: '開発モードでアプリを差し替えた回数がこれに達したら、画面を作り直す。古い版のモジュールがメモリに溜まるため。環境変数 DURUN_OS_DEV_RELOAD_LIMIT があればそちらを使う。',
    default: 30,
    min: 1,
    max: 500,
    step: 1,
    unit: '回',
  },
];

/** 壁紙にできる画像の種類と、保存するときの拡張子。SVG は、開かれると中のスクリプトが動くので受けない。 */
export const IMAGE_TYPES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
/** 保存した画像の名前。メインが付ける「時刻.拡張子」だけを受ける。パスの区切りを通さないため。 */
const IMAGE_NAME = new RegExp(String.raw`^\d+\.(${Object.values(IMAGE_TYPES).join('|')})$`);
export const isImageName = (v: unknown): v is string => typeof v === 'string' && IMAGE_NAME.test(v);

/** 保存した画像を画面から読む URL。名前を変えるたびに URL が変わるので、読み直しが要らない。 */
export const imageUrlOf = (key: string, name: string): string | undefined => (isImageName(name) ? `app://shell/images/${key}/${name}` : undefined);

// 先頭の範囲はアプリの id と同じ形（session-chat のようにハイフンを含む）を受ける。
const KEY = /^[a-z][a-zA-Z0-9-]*(\.[a-z][a-zA-Z0-9]*)+$/;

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
  if (s.help !== undefined && !s.help.trim()) return `${s.key}: help が空`;
  if (s.type === 'number' && s.unit !== undefined && !s.unit.trim()) return `${s.key}: unit が空`;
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

/** 版 1 の値を版 2 の項目に移す。真偽だった並び順は enum に、割合（0.5）だったしきい値は % の数にする。 */
const migrateV1 = (values: Record<string, unknown>): void => {
  const newest = values['notes.newestFirst'];
  if (typeof newest === 'boolean') values['notes.order'] = newest ? 'newest' : 'oldest';
  delete values['notes.newestFirst'];
  const ratio = values['windows.tearOffRatio'];
  if (typeof ratio === 'number') values['windows.tearOffThreshold'] = Math.round(ratio * 100);
  delete values['windows.tearOffRatio'];
};

/**
 * ファイルから読んだ値を今の形に読み替える。読めない形は空にする。
 * スキーマに無いキーは残す。アプリを外している間に、そのアプリの設定を失わないため（VS Code と同じ）。
 */
export const migrateSettings = (raw: unknown): SettingsDoc => {
  if (!raw || typeof raw !== 'object') return emptySettings();
  const r = raw as { version?: unknown; values?: unknown };
  if ((r.version !== 1 && r.version !== 2) || !r.values || typeof r.values !== 'object' || Array.isArray(r.values)) return emptySettings();
  const values = { ...(r.values as Record<string, unknown>) };
  if (r.version === 1) migrateV1(values);
  return { version: 2, values };
};

/** 項目のあるカテゴリだけを、システムのカテゴリ、アプリのカテゴリの順に並べる。アプリのカテゴリはアプリの名前とアイコンを使う。 */
export const categoriesOf = (schemas: ReadonlyMap<string, SettingSchema>, manifests: readonly Pick<AppManifest, 'id' | 'title' | 'icon'>[]): SettingCategory[] => {
  const used = new Set([...schemas.values()].map((s) => s.category));
  const own: SettingCategory[] = manifests.map((m) => ({ id: m.id, title: m.title, icon: m.icon }));
  return [...SYSTEM_CATEGORIES, ...own].filter((c) => used.has(c.id));
};

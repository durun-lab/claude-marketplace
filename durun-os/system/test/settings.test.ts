import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettingSchema } from '@durun-os/sdk';
import { categoriesOf, collectSchemas, emptySettings, fits, imageUrlOf, migrateSettings, resetSetting, schemaError, SYSTEM_SETTINGS, valueOf, writeSetting } from '../src/settings.ts';

const num: SettingSchema = { key: 'windows.gap', type: 'number', title: '間', category: 'windows', default: 4, min: 0, max: 10 };

test('システムの項目は検証を通る', () => {
  assert.deepEqual(collectSchemas([]).errors, []);
  assert.equal(collectSchemas([]).schemas.size, SYSTEM_SETTINGS.length);
});

test('誤ったスキーマを見つける', () => {
  assert.match(schemaError({ ...num, key: 'gap' }) ?? '', /範囲.名前/);
  assert.match(schemaError({ ...num, default: 11 }) ?? '', /既定値/);
  assert.match(schemaError({ ...num, min: 5, max: 1, default: 3 }) ?? '', /min/);
  assert.match(schemaError({ key: 'a.b', type: 'enum', title: 'x', category: 'windows', default: 'z', options: [{ value: 'y', label: 'y' }] }) ?? '', /既定値/);
  assert.match(schemaError({ key: 'a.b', type: 'enum', title: 'x', category: 'windows', default: 'z', options: [] }) ?? '', /選択肢/);
  assert.match(schemaError({ ...num, category: 'nowhere' }) ?? '', /カテゴリ/);
  assert.match(schemaError({ ...num, category: undefined }) ?? '', /カテゴリが無い/);
  assert.equal(schemaError(num), undefined);
});

test('ハイフンを含むアプリの id でも、項目のキーに使える', () => {
  const s: SettingSchema = { key: 'session-chat.model', type: 'string', title: 'モデル', default: '' };
  assert.equal(collectSchemas([{ id: 'session-chat', settings: [s] }]).errors.length, 0);
});

test('アプリの項目は自分の id で始め、カテゴリを省くと自分の分野に入る', () => {
  const ok: SettingSchema = { key: 'notes.big', type: 'boolean', title: '大きく', default: false };
  const bad: SettingSchema = { key: 'other.big', type: 'boolean', title: '大きく', default: false };
  const dup: SettingSchema = { key: 'appearance.skin', type: 'string', title: '横取り', default: '' };
  const set = collectSchemas([{ id: 'notes', settings: [ok, bad] }, { id: 'appearance', settings: [dup] }]);
  assert.equal(set.schemas.get('notes.big')?.category, 'notes');
  assert.equal(set.schemas.has('other.big'), false);
  assert.equal(set.schemas.get('appearance.skin')?.type, 'enum');
  assert.equal(set.errors.length, 2);
  const cats = categoriesOf(set.schemas, [{ id: 'notes', title: 'メモ', icon: '📝' }, { id: 'browser', title: 'ブラウザ', icon: '🌐' }]);
  assert.deepEqual(cats.map((c) => c.id), ['appearance', 'windows', 'mouse', 'devices', 'conversations', 'notify', 'debug', 'notes']);
});

test('未設定、型の合わない値、範囲の外は既定値に戻す。スキーマに無いキーは読めない', () => {
  const { schemas } = collectSchemas([], [...SYSTEM_SETTINGS, num]);
  const values = { 'appearance.skin': 'vista', 'windows.fitOnResize': 'yes', 'windows.gap': 99, 'unknown.key': 1 };
  assert.equal(valueOf(schemas, values, 'appearance.skin'), 'xp');
  assert.equal(valueOf(schemas, values, 'windows.fitOnResize'), true);
  assert.equal(valueOf(schemas, values, 'windows.gap'), 4);
  assert.equal(valueOf(schemas, {}, 'windows.tearOffThreshold'), 50);
  assert.equal(valueOf(schemas, values, 'unknown.key'), undefined);
  assert.equal(valueOf(schemas, { 'appearance.skin': '98' }, 'appearance.skin'), '98');
});

test('書けるのはスキーマに合う値だけ。既定値と同じなら保存から消す', () => {
  const { schemas } = collectSchemas([]);
  const d1 = writeSetting(emptySettings(), schemas, 'appearance.skin', '98');
  assert.deepEqual(d1?.values, { 'appearance.skin': '98' });
  assert.equal(writeSetting(emptySettings(), schemas, 'appearance.skin', 'vista'), undefined);
  assert.equal(writeSetting(emptySettings(), schemas, 'windows.tearOffThreshold', 2), undefined);
  assert.equal(writeSetting(emptySettings(), schemas, 'nope.key', 1), undefined);
  assert.deepEqual(d1 && writeSetting(d1, schemas, 'appearance.skin', 'xp')?.values, {});
  assert.deepEqual(d1 && resetSetting(d1, 'appearance.skin').values, {});
});

test('読めない形の保存は空にし、スキーマに無いキーは残す', () => {
  assert.deepEqual(migrateSettings(undefined), emptySettings());
  assert.deepEqual(migrateSettings({ version: 9, values: { a: 1 } }), emptySettings());
  assert.deepEqual(migrateSettings({ version: 1, values: [] }), emptySettings());
  assert.deepEqual(migrateSettings({ version: 1, values: { 'gone.app': 1 } }).values, { 'gone.app': 1 });
});

test('画像の項目は、空か保存した形の名前だけを値に受け、URL にできる', () => {
  const img: SettingSchema = { key: 'appearance.wallpaper', type: 'image', title: '壁紙', category: 'appearance', default: '' };
  assert.equal(fits(img, ''), true);
  assert.equal(fits(img, '1700000000000.png'), true);
  assert.equal(fits(img, '../a.png'), false);
  assert.equal(fits(img, 'a.svg'), false);
  assert.equal(imageUrlOf('appearance.wallpaper', '12.jpg'), 'app://shell/images/appearance.wallpaper/12.jpg');
  assert.equal(imageUrlOf('appearance.wallpaper', '../x'), undefined);
});
test('システムの項目は全部 help を持ち、項目名は文にしない', () => {
  for (const s of SYSTEM_SETTINGS) {
    assert.ok(s.help, `${s.key}: help が無い`);
    assert.doesNotMatch(s.title, /[。（）]|する$|させる$/, `${s.key}: 項目名が文になっている`);
  }
});

test('help と unit が空の項目は誤り', () => {
  assert.match(schemaError({ ...num, help: ' ' }) ?? '', /help/);
  assert.match(schemaError({ ...num, unit: '' }) ?? '', /unit/);
  assert.equal(schemaError({ ...num, help: '間を決める。', unit: 'px' }), undefined);
});

test('版 1 の保存は、並び順としきい値を新しい項目に移す', () => {
  const m = migrateSettings({ version: 1, values: { 'notes.newestFirst': true, 'windows.tearOffRatio': 0.65, 'gone.app': 1 } });
  assert.deepEqual(m, { version: 2, values: { 'notes.order': 'newest', 'windows.tearOffThreshold': 65, 'gone.app': 1 } });
  assert.deepEqual(migrateSettings({ version: 1, values: { 'notes.newestFirst': false } }).values, { 'notes.order': 'oldest' });
  assert.deepEqual(migrateSettings({ version: 2, values: { 'notes.order': 'newest' } }).values, { 'notes.order': 'newest' });
});

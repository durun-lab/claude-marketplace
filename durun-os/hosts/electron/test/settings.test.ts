import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSettings } from '../src/main/settings.ts';

const withDir = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-settings-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('書いた値はファイルに残り、開き直しても読める', () => {
  withDir((dir) => {
    const a = createSettings(dir);
    assert.equal(a.set('appearance.skin', '98'), true);
    const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(saved, { version: 2, values: { 'appearance.skin': '98' } });
    assert.deepEqual(createSettings(dir).doc().values, { 'appearance.skin': '98' });
  });
});

test('型の合わない値とスキーマに無いキーは書かない', () => {
  withDir((dir) => {
    const s = createSettings(dir);
    assert.equal(s.set('appearance.skin', 'vista'), false);
    assert.equal(s.set('notes.newestFirst', true), false);
    assert.deepEqual(s.doc().values, {});
  });
});

test('アプリの項目は、画面が知らせてから書ける', () => {
  withDir((dir) => {
    const s = createSettings(dir);
    s.declare([{ id: 'notes', settings: [{ key: 'notes.newestFirst', type: 'boolean', title: '新しい順', default: false }] }]);
    assert.equal(s.set('notes.newestFirst', true), true);
    assert.equal(s.reset('notes.newestFirst'), true);
    assert.equal(s.reset('notes.newestFirst'), false);
  });
});

test('壊れたファイルは空の設定で開き、外したアプリの値は残す', () => {
  withDir((dir) => {
    writeFileSync(join(dir, 'settings.json'), '{ broken');
    assert.deepEqual(createSettings(dir).doc().values, {});
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ version: 2, values: { 'gone.app': 1 } }));
    const s = createSettings(dir);
    s.set('appearance.skin', '98');
    assert.deepEqual(s.doc().values, { 'gone.app': 1, 'appearance.skin': '98' });
  });
});

test('壁紙の画像を置くと値になり、選び直すと前の画像を消し、なしに戻すと全部消える', () => {
  withDir((dir) => {
    const s = createSettings(dir);
    const imgs = join(dir, 'images', 'appearance.wallpaper');
    assert.equal(s.setImage('appearance.wallpaper', 'image/png', Buffer.from('png')), true);
    const first = s.doc().values['appearance.wallpaper'] as string;
    assert.match(first, /^\d+\.png$/);
    assert.deepEqual(readFileSync(s.imagePath('appearance.wallpaper', first) ?? ''), Buffer.from('png'));
    // 開き直しても同じ画像を指す。
    assert.equal(createSettings(dir).doc().values['appearance.wallpaper'], first);
    // 同じミリ秒に重ならないよう、名前が変わるまで待つ。
    const until = Date.now() + 2;
    while (Date.now() < until);
    assert.equal(s.setImage('appearance.wallpaper', 'image/webp', Buffer.from('webp')), true);
    assert.deepEqual(readdirSync(imgs), [s.doc().values['appearance.wallpaper']]);
    assert.equal(s.reset('appearance.wallpaper'), true);
    assert.deepEqual(readdirSync(imgs), []);
  });
});

test('画像は、項目でないキー・種類違い・空・パスをたどる名前を受けない', () => {
  withDir((dir) => {
    const s = createSettings(dir);
    assert.equal(s.setImage('appearance.skin', 'image/png', Buffer.from('x')), false);
    assert.equal(s.setImage('appearance.wallpaper', 'image/svg+xml', Buffer.from('<svg/>')), false);
    assert.equal(s.setImage('appearance.wallpaper', 'image/png', Buffer.alloc(0)), false);
    assert.equal(s.set('appearance.wallpaper', '../settings.json'), false);
    assert.equal(s.imagePath('appearance.wallpaper', '../settings.json'), undefined);
  });
});

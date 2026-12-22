import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileEntry } from '@durun-os/sdk';
import { addFavorite, clampPreview, DEFAULT_PREVIEW, favoriteLabels, FAVORITES_MAX, isFavorite, parseFavorites, previewTarget, removeFavorite, createNav, DEFAULT_SORT, DEFAULT_SIDE, DEFAULT_WIDTHS, clampColumn, clampSide, displayName, folderTitle, initialState, migrateState, NO_SELECTION, pickSelection, pruneSelection, selectAll, statusFields, formatTotal, visibleEntries, formatSize, goBack, goForward, joinPath, kindLabel, navigate, normalizePath, parentOf, shownLayout, sortEntries, toggleSort } from '../src/model.ts';

const start = initialState('C:\\a');
const e = (name: string, kind: FileEntry['kind'], size = 0, mtime = 0): FileEntry => ({ name, kind, size, mtime });

test('1 つ上は Windows でも POSIX でも根で止まる', () => {
  assert.equal(parentOf('C:\\Users\\me'), 'C:\\Users');
  assert.equal(parentOf('C:\\Users'), 'C:\\');
  assert.equal(parentOf('C:\\'), undefined);
  assert.equal(parentOf('/home/me/'), '/home');
  assert.equal(parentOf('/home'), '/');
  assert.equal(parentOf('/'), undefined);
});

test('入力のパスは、ドライブ名だけなら根にし、末尾の区切りを落とす', () => {
  assert.equal(normalizePath(' D: '), 'D:\\');
  assert.equal(normalizePath('C:\\x\\'), 'C:\\x');
  assert.equal(normalizePath('C:\\'), 'C:\\');
  assert.equal(joinPath('C:\\', 'f'), 'C:\\f');
  assert.equal(joinPath('/home', 'f'), '/home/f');
});

test('移ると履歴に積み、進む履歴は捨てる。同じ場所への移動は何も変えない', () => {
  const b = navigate(navigate(start, 'C:\\b'), 'C:\\c');
  assert.deepEqual([b.path, b.back], ['C:\\c', ['C:\\a', 'C:\\b']]);
  const back = goBack(b);
  assert.deepEqual([back.path, back.forward], ['C:\\b', ['C:\\c']]);
  assert.equal(goForward(back).path, 'C:\\c');
  assert.deepEqual(navigate(back, 'C:\\d').forward, []);
  assert.equal(navigate(start, 'C:\\a'), start);
  assert.equal(goBack(start), start);
});

test('入口が決まる前（path が空）の移動は履歴に残さない', () => {
  assert.deepEqual(navigate({ ...start, path: '' }, 'C:\\h').back, []);
});

test('窓ごとの createNav は互いの履歴に触れない', () => {
  const a = createNav(start);
  const b = createNav(start);
  a.go('C:\\x');
  assert.equal(b.get().path, 'C:\\a');
  const seen: string[] = [];
  b.subscribe((s) => seen.push(s.path));
  a.back();
  b.up();
  assert.deepEqual(seen, ['C:\\']);
});

test('並べ替えはフォルダが先で、列の値、同点なら名前の順。向きを替えてもフォルダは先', () => {
  const list = [e('b.txt', 'file', 10, 3), e('a.txt', 'file', 20, 1), e('z', 'dir', 0, 2), e('m', 'dir', 0, 9)];
  assert.deepEqual(sortEntries(list, DEFAULT_SORT).map((x) => x.name), ['m', 'z', 'a.txt', 'b.txt']);
  assert.deepEqual(sortEntries(list, { key: 'size', desc: true }).map((x) => x.name), ['z', 'm', 'a.txt', 'b.txt']);
  assert.deepEqual(sortEntries(list, { key: 'mtime', desc: false }).map((x) => x.name), ['z', 'm', 'a.txt', 'b.txt']);
});

test('同じ列を押すと向きが逆、別の列なら昇順から', () => {
  assert.deepEqual(toggleSort(DEFAULT_SORT, 'name'), { key: 'name', desc: true });
  assert.deepEqual(toggleSort({ key: 'name', desc: true }, 'size'), { key: 'size', desc: false });
});

test('幅は範囲に収め、窓ごとの createNav に別々に持つ', () => {
  assert.equal(clampColumn(3), 40);
  assert.equal(clampSide(9999), 480);
  const a = createNav(start);
  const b = createNav(start);
  a.setWidth('name', 321.4);
  a.setSide(220);
  assert.deepEqual([a.get().widths.name, a.get().side], [321, 220]);
  assert.deepEqual([b.get().widths, b.get().side], [DEFAULT_WIDTHS, DEFAULT_SIDE]);
  a.setSort('size');
  assert.deepEqual(a.get().sort, { key: 'size', desc: false });
});

test('版 1 と版 2 の保存値は足りない幅を足して読み替え、壊れた値は捨てる', () => {
  const v1 = { path: 'C:\\x', back: ['C:\\'], forward: [], sort: { key: 'mtime', desc: true } };
  assert.deepEqual(migrateState(v1, 1), { ...v1, side: DEFAULT_SIDE, widths: DEFAULT_WIDTHS, preview: DEFAULT_PREVIEW });
  const v2 = { ...v1, side: 200, widths: DEFAULT_WIDTHS };
  assert.deepEqual(migrateState(v2, 2), { ...v2, preview: DEFAULT_PREVIEW });
  const v3 = { ...v2, preview: 300 };
  assert.deepEqual(migrateState(v3, 3), v3);
  assert.equal(migrateState(v1, 9), undefined);
  // 壊れた値と、ほかのアプリの保存値。
  for (const broken of [null, { path: 1 }, { cwd: '/w' }, { ...v3, back: [1] }, { ...v3, sort: {} }, { ...v3, widths: {} }, { ...v3, side: '1' }, { ...v3, preview: null }]) {
    assert.equal(migrateState(broken, 3), undefined, JSON.stringify(broken));
  }
  assert.equal(migrateState(v1, 2), undefined);
});

test('窓の見出しは、いまのフォルダの名前。ドライブは C:', () => {
  assert.equal(folderTitle('C:\\Users\\me'), 'me');
  assert.equal(folderTitle('C:\\'), 'C:');
  assert.equal(folderTitle('D:'), 'D:');
  assert.equal(folderTitle('/home/me/'), 'me');
  assert.equal(folderTitle('/'), '/');
  assert.equal(folderTitle(''), '');
});

test('隠しファイルは設定で出し分ける', () => {
  const list: FileEntry[] = [e('a', 'file'), { ...e('.h', 'file'), hidden: true }];
  const names = (showHidden: boolean) => visibleEntries(list, { showHidden, showExtensions: true }).map((x) => x.name);
  assert.deepEqual(names(false), ['a']);
  assert.deepEqual(names(true), ['a', '.h']);
});

test('拡張子を隠すのはファイルだけで、先頭が . の名前は丸ごと残す', () => {
  assert.equal(displayName(e('a.tar.gz', 'file'), false), 'a.tar');
  assert.equal(displayName(e('a.txt', 'file'), true), 'a.txt');
  assert.equal(displayName(e('.env', 'file'), false), '.env');
  assert.equal(displayName(e('v1.2', 'dir'), false), 'v1.2');
});

test('選択は、クリックで 1 つ、Ctrl で足し引き、Shift で範囲、Ctrl+Shift で範囲を足す', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  const names = (s: { names: ReadonlySet<string> }) => [...s.names].sort();
  const one = pickSelection(NO_SELECTION, order, 'b');
  assert.deepEqual(names(one), ['b']);
  assert.deepEqual(names(pickSelection(one, order, 'd', { ctrl: true })), ['b', 'd']);
  assert.deepEqual(names(pickSelection(pickSelection(one, order, 'd', { ctrl: true }), order, 'd', { ctrl: true })), ['b']);
  const range = pickSelection(one, order, 'd', { shift: true });
  assert.deepEqual(names(range), ['b', 'c', 'd']);
  assert.equal(range.anchor, 'b');
  assert.deepEqual(names(pickSelection(pickSelection(NO_SELECTION, order, 'a'), order, 'e', { shift: true, ctrl: true })), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(names(selectAll(order)), order);
  assert.deepEqual(names(pruneSelection(selectAll(order), ['a', 'c'])), ['a', 'c']);
});

test('ステータスバーは、項目の数と、選んだ数・ファイルの合計サイズを出す', () => {
  const list = [e('d', 'dir'), e('a', 'file', 1024), e('b', 'file', 1536)];
  assert.deepEqual(statusFields(list, NO_SELECTION), { count: '3 個のオブジェクト', size: '' });
  assert.deepEqual(statusFields(list, selectAll(['a', 'b'])), { count: '2 個のオブジェクトを選択', size: '2.5 KB' });
  assert.deepEqual(statusFields(list, selectAll(['d'])), { count: '1 個のオブジェクトを選択', size: '' });
  assert.equal(formatTotal(500), '500 バイト');
  assert.equal(formatTotal(5 * 1024 * 1024), '5 MB');
});

test('種類とサイズの文字は XP に倣う', () => {
  assert.equal(kindLabel(e('a.txt', 'file')), 'TXT ファイル');
  assert.equal(kindLabel(e('Makefile', 'file')), 'ファイル');
  assert.equal(kindLabel(e('.env', 'file')), 'ファイル');
  assert.equal(formatSize(e('d', 'dir')), '');
  assert.equal(formatSize(e('f', 'file', 0)), '1 KB');
  assert.equal(formatSize(e('f', 'file', 1500)), '2 KB');
  assert.equal(formatSize(e('f', 'file', 5 * 1024 * 1024)), '5 MB');
});

test('プレビューは 1 つだけ選んでいるときの項目を出す', () => {
  const list = [e('a', 'file'), e('b', 'file')];
  assert.equal(previewTarget(list, pickSelection(NO_SELECTION, ['a', 'b'], 'b'))?.name, 'b');
  assert.equal(previewTarget(list, NO_SELECTION), undefined);
  assert.equal(previewTarget(list, selectAll(['a', 'b'])), undefined);
  assert.equal(createNav(start).get().preview, DEFAULT_PREVIEW);
  assert.equal(clampPreview(1), 120);
});

test('お気に入りは設定の文字列から読み、壊れた値は空にする', () => {
  assert.deepEqual(parseFavorites('["C:\\\\a",1,""]'), ['C:\\a']);
  assert.deepEqual(parseFavorites('{'), []);
  assert.deepEqual(parseFavorites(undefined), []);
});

test('お気に入りは同じフォルダを重ねず、外せて、上限で止まる', () => {
  const list = addFavorite([], 'C:\\Work\\');
  assert.deepEqual(list, ['C:\\Work']);
  assert.deepEqual(addFavorite(list, 'c:/work'), list);
  assert.ok(isFavorite(list, 'c:\\WORK'));
  assert.equal(isFavorite(['/home/A'], '/home/a'), false);
  assert.deepEqual(removeFavorite(list, 'c:\\work'), []);
  const full = Array.from({ length: FAVORITES_MAX }, (_, i) => `/d/${i}`);
  assert.equal(addFavorite(full, '/d/new').length, FAVORITES_MAX);
});

test('お気に入りの名前は、重なるときだけパスで出す', () => {
  assert.deepEqual(favoriteLabels(['/a/src', '/b/src', '/c']).map((f) => f.label), ['/a/src', '/b/src', 'c']);
});

test('プレビューを出している間は、人間が変えていない幅だけを狭める', () => {
  const start = initialState('C:\\');
  assert.deepEqual(shownLayout(start, false), { side: DEFAULT_SIDE, widths: DEFAULT_WIDTHS });
  const narrow = shownLayout(start, true);
  assert.ok(narrow.side < DEFAULT_SIDE && narrow.widths.name < DEFAULT_WIDTHS.name);
  const nav = createNav(start);
  nav.setWidth('name', 300, narrow.widths);
  nav.setSide(200);
  assert.deepEqual(shownLayout(nav.get(), true), { side: 200, widths: { ...narrow.widths, name: 300 } });
});

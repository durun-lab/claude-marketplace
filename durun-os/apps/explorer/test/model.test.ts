import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileEntry } from '@durun-os/sdk';
import { createNav, DEFAULT_SORT, formatSize, goBack, goForward, joinPath, kindLabel, navigate, normalizePath, parentOf, sortEntries, toggleSort } from '../src/model.ts';

const start = { path: 'C:\\a', back: [], forward: [], sort: DEFAULT_SORT };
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

test('種類とサイズの文字は XP に倣う', () => {
  assert.equal(kindLabel(e('a.txt', 'file')), 'TXT ファイル');
  assert.equal(kindLabel(e('Makefile', 'file')), 'ファイル');
  assert.equal(kindLabel(e('.env', 'file')), 'ファイル');
  assert.equal(formatSize(e('d', 'dir')), '');
  assert.equal(formatSize(e('f', 'file', 0)), '1 KB');
  assert.equal(formatSize(e('f', 'file', 1500)), '2 KB');
  assert.equal(formatSize(e('f', 'file', 5 * 1024 * 1024)), '5 MB');
});

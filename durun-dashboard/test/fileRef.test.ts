import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiffFile } from '../shared/types.ts';
import { diffBatchEnd, findFocus, isFileRef, splitFilePaths } from '../client/fileRef.ts';

test('ファイルを指すコードだけを見分け、相対パス、絶対パス、ファイル名だけの指定から差分のファイルと行を探す', () => {
  assert.deepEqual(['client/Home.tsx:32', 'README.md', 'server/main.ts:10-20', '.github/workflows/ci.yml', 'conf.d/app.json', '~/out/S1-3.mp4', 'shot.PNG'].map(isFileRef), [true, true, true, true, true, true, true]);
  assert.deepEqual(
    ['meta.title', 'pnpm check', 'example.com', '8eacda8', 'cdn.example-x.app/assets/js/main.js'].map(isFileRef),
    [false, false, false, false, false],
  );

  const files = ['client/Home.tsx', 'server/main.ts'].map((path) => ({ path }) as DiffFile);
  assert.deepEqual(findFocus(files, 'server/main.ts:160'), { index: 1, line: 160 });
  assert.deepEqual(findFocus(files, '/Users/me/repo/client/Home.tsx'), { index: 0, line: undefined });
  assert.deepEqual(findFocus(files, 'main.ts:3-5'), { index: 1, line: 3 });
  assert.equal(findFocus(files, 'server/haiku.ts'), undefined);
});

test('Windows のパスも、ドライブ名と \\ の区切りを含めてファイルとみなし、地の文から切り出す', () => {
  assert.deepEqual(['D:\\dev\\mm-export-out\\stage0.mp4', 'C:/Users/me/a.ts:3', 'client\\Home.tsx'].map(isFileRef), [true, true, true]);
  assert.deepEqual(['a:b.ts', 'D:\\dev\\out dir\\a.mp4'].map(isFileRef), [false, false]);
  const text = '書き出し先は D:\\dev\\mm-export-out\\stage0.mp4（再生できる）';
  assert.deepEqual(splitFilePaths(text).filter((p) => p.file).map((p) => p.text), ['D:\\dev\\mm-export-out\\stage0.mp4']);
  const files = ['client/Home.tsx'].map((path) => ({ path }) as DiffFile);
  assert.deepEqual(findFocus(files, 'E:\\repo\\client\\Home.tsx:5'), { index: 0, line: 5 });
});

test('地の文のファイルパスを、空白を置かずに続く日本語や文末の句点と分けて切り出す', () => {
  const text = 'ファイル: ~/.claude/jobs/1/report-1521.md（校正済み）と client/Home.tsx:32、e.g. Node 22 で README.md.';
  const pieces = splitFilePaths(text);
  assert.equal(pieces.map((p) => p.text).join(''), text);
  assert.deepEqual(pieces.filter((p) => p.file).map((p) => p.text), ['~/.claude/jobs/1/report-1521.md', 'client/Home.tsx:32', 'README.md']);
});

test('/ か ~/ で始まる地の文のパスは、日本語のファイル名も続く文と分けて切り出す', () => {
  const text = '設計は /tmp/hub/CATS-1_設計.mdに、メモは ~/メモ/a.md:3（下書き）にあります。https://example.com/doc/b.md は除く';
  assert.deepEqual(splitFilePaths(text).filter((p) => p.file).map((p) => p.text), ['/tmp/hub/CATS-1_設計.md', '~/メモ/a.md:3']);
});

test('大きな差分は、表の行の数が合わせて決めた数に収まるファイルずつ描き、決めた数より多いファイルも 1 つは描く', () => {
  const files = [499, 399, 299, 3999, 9].map((n) => ({ hunks: [{ lines: Array(n).fill({}) }] }) as DiffFile);
  assert.deepEqual([0, 2, 3, 4, 5].map((from) => diffBatchEnd(files, from, 1000)), [2, 3, 4, 5, 5]);
});

test('地の文の隠しフォルダーを含む絶対パスを切り出し、ファイルでない URL の一部は前後の文とつないだまま返す', () => {
  assert.deepEqual(splitFilePaths('README: /Users/me/.durun-dashboard/topics/live/web-1207/README.md を見て'), [
    { text: 'README: ', file: false },
    { text: '/Users/me/.durun-dashboard/topics/live/web-1207/README.md', file: true },
    { text: ' を見て', file: false },
  ]);
  assert.deepEqual(splitFilePaths('PR は https://github.com/o/r/pull/12 です'), [{ text: 'PR は https://github.com/o/r/pull/12 です', file: false }]);
});

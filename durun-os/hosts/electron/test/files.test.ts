import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { IMAGE_LIMIT, listDir, readContent, rootsOf, TEXT_LIMIT } from '../src/main/files.ts';

const withDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'durun-files-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('list は項目の名前・種類・大きさ・更新日時を返す', async () => {
  await withDir(async (dir) => {
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'a.txt'), 'hello');
    const entries = (await listDir(dir)).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(entries.map((e) => [e.name, e.kind, e.size]), [['a.txt', 'file', 5], ['sub', 'dir', 0]]);
    assert.ok(entries.every((e) => e.mtime > 0));
  });
});

test('list は名前が . で始まる項目だけを hidden にする', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, '.dot'), '');
    await writeFile(join(dir, 'plain'), '');
    const by = Object.fromEntries((await listDir(dir)).map((e) => [e.name, e.hidden]));
    assert.deepEqual(by, { '.dot': true, plain: undefined });
  });
});

test('フォルダが読めなければ、パスと理由を message にして reject する', async () => {
  await withDir(async (dir) => {
    await assert.rejects(listDir(join(dir, 'none')), /none: 見つかりません/);
    await writeFile(join(dir, 'f'), '');
    await assert.rejects(listDir(join(dir, 'f')), /フォルダではありません|ENOTDIR/);
  });
});

test('roots は Windows ではホームと存在するドライブ、それ以外ではホームと / を返す', async () => {
  const win = await rootsOf('win32', 'C:\\Users\\me', async (p) => p === 'C:\\' || p === 'E:\\');
  assert.deepEqual(win, [{ name: 'me', path: 'C:\\Users\\me' }, { name: 'C:', path: 'C:\\' }, { name: 'E:', path: 'E:\\' }]);
  assert.deepEqual(await rootsOf('linux', '/home/me'), [{ name: 'me', path: '/home/me' }, { name: '/', path: '/' }]);
});

const PNG_HEAD = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');

const contentOf = async (name: string, body: string | Buffer): Promise<Awaited<ReturnType<typeof readContent>>> => {
  let out!: Awaited<ReturnType<typeof readContent>>;
  await withDir(async (dir) => {
    await writeFile(join(dir, name), body);
    out = await readContent(join(dir, name));
  });
  return out;
};

test('read は文字を返し、空のファイルは空の文字にする', async () => {
  assert.deepEqual(await contentOf('a.txt', 'こんにちは'), { kind: 'text', text: 'こんにちは', truncated: false });
  assert.deepEqual(await contentOf('empty', ''), { kind: 'text', text: '', truncated: false });
});

test('read は上限を超える文字を先頭だけにし、切れた 1 文字は出さない', async () => {
  const c = await contentOf('long.txt', 'あ'.repeat(TEXT_LIMIT));
  assert.ok(c.kind === 'text' && c.truncated);
  assert.equal(c.text, 'あ'.repeat(Math.floor(TEXT_LIMIT / 3)));
  const exact = await contentOf('exact.txt', 'a'.repeat(TEXT_LIMIT));
  assert.ok(exact.kind === 'text' && !exact.truncated && exact.text.length === TEXT_LIMIT);
});

test('read は Shift_JIS と BOM つきの UTF-16 を文字として読む', async () => {
  assert.deepEqual(await contentOf('sjis.txt', Buffer.from([0x93, 0xfa, 0x96, 0x7b])), { kind: 'text', text: '日本', truncated: false });
  assert.deepEqual(await contentOf('u16.txt', Buffer.from('\ufeffab', 'utf16le')), { kind: 'text', text: 'ab', truncated: false });
});

test('read はバイナリを文字として返さない', async () => {
  const binary = { kind: 'none', reason: 'binary' };
  assert.deepEqual(await contentOf('nul.bin', Buffer.from([65, 0, 66])), binary);
  assert.deepEqual(await contentOf('bad.bin', Buffer.from([0xff, 0xff, 0x80, 0xfd])), binary);
  assert.deepEqual(await contentOf('doc.pdf', '%PDF-1.7\n'), binary);
});

test('read は画像を先頭のバイトで見分け、拡張子が画像でも文字なら文字にする', async () => {
  assert.deepEqual(await contentOf('noext', PNG_HEAD), { kind: 'image', mediaType: 'image/png', data: PNG_HEAD.toString('base64') });
  for (const [head, type] of [['\xff\xd8\xff', 'image/jpeg'], ['GIF89a', 'image/gif'], ['RIFF\x01\x00\x00\x00WEBP', 'image/webp']] as const) {
    const c = await contentOf('x', Buffer.from(head, 'latin1'));
    assert.equal(c.kind === 'image' && c.mediaType, type);
  }
  const svg = await contentOf('a.SVG', '<svg/>');
  assert.equal(svg.kind === 'image' && svg.mediaType, 'image/svg+xml');
  assert.equal((await contentOf('fake.png', 'text')).kind, 'text');
  assert.equal((await contentOf('page.html', '<script>1</script>')).kind, 'text');
});

test('read は上限を超える画像を返さない', async () => {
  const big = Buffer.concat([PNG_HEAD, Buffer.alloc(IMAGE_LIMIT)]);
  assert.deepEqual(await contentOf('big.png', big), { kind: 'none', reason: 'tooLarge' });
});

test('read は相対パス、フォルダ、無いファイルを reject する', async () => {
  await assert.rejects(readContent('package.json'), /絶対パスではありません/);
  await withDir(async (dir) => {
    await assert.rejects(readContent(dir), /ファイルではありません/);
    await assert.rejects(readContent(join(dir, 'none')), /none: 見つかりません/);
  });
});

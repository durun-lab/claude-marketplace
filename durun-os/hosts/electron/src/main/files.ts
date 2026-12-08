// アプリ「エクスプローラー」に渡す、この PC のフォルダの読み。fs を読むのは、この PC の持ち主であるホストのメインだけにする。
// OS の差（ドライブ）は os を引数で受け、badge.ts と同じく、どの OS の分も別の OS の上でテストできる。
import { access, lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileEntry, FileRoot } from '@durun-os/sdk';

const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 1 項目を読む。読めなければ undefined にして、一覧から飛ばす。symlink は先がフォルダならフォルダとして歩けるようにする。 */
const entryOf = async (dir: string, name: string): Promise<FileEntry | undefined> => {
  const path = join(dir, name);
  try {
    const own = await lstat(path);
    if (!own.isSymbolicLink()) return { name, kind: own.isDirectory() ? 'dir' : 'file', size: own.isDirectory() ? 0 : own.size, mtime: own.mtimeMs };
    const target = await stat(path).catch(() => undefined);
    if (target?.isDirectory()) return { name, kind: 'dir', size: 0, mtime: target.mtimeMs };
    return { name, kind: 'link', size: target?.size ?? 0, mtime: (target ?? own).mtimeMs };
  } catch {
    return undefined;
  }
};

const REASONS: Record<string, string> = { ENOENT: '見つかりません', ENOTDIR: 'フォルダではありません', EACCES: 'アクセスが拒否されました', EPERM: 'アクセスが拒否されました' };

/** フォルダの中身。フォルダ自体が読めなければ、理由を message にして reject する。 */
export const listDir = async (path: string): Promise<FileEntry[]> => {
  let names: string[];
  try {
    names = await readdir(path);
  } catch (e) {
    throw new Error(`${path}: ${REASONS[(e as NodeJS.ErrnoException).code ?? ''] ?? (e as Error).message}`);
  }
  const entries = await Promise.all(names.map((n) => entryOf(path, n)));
  // 隠しファイルは、どの OS でも名前が . で始まるものだけにする（Windows の属性は node の fs で読めないため）。
  return entries.filter((e): e is FileEntry => e !== undefined).map((e) => (e.name.startsWith('.') ? { ...e, hidden: true } : e));
};

const readable = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/** 入口の一覧。ホームを先頭に、Windows なら読めるドライブ、それ以外は / を足す。 */
export const rootsOf = async (os: NodeJS.Platform, home: string, exists: (path: string) => Promise<boolean> = readable): Promise<FileRoot[]> => {
  const roots: FileRoot[] = [{ name: home.split(/[\\/]/).filter(Boolean).pop() ?? home, path: home }];
  if (os !== 'win32') return [...roots, { name: '/', path: '/' }];
  const drives = await Promise.all([...DRIVE_LETTERS].map(async (l) => ((await exists(`${l}:\\`)) ? { name: `${l}:`, path: `${l}:\\` } : undefined)));
  return [...roots, ...drives.filter((d): d is FileRoot => d !== undefined)];
};

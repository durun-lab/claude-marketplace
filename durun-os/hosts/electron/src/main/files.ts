// アプリ「エクスプローラー」に渡す、この PC のフォルダの読み。fs を読むのは、この PC の持ち主であるホストのメインだけにする。
// OS の差（ドライブ、隠し属性）は os を引数で受け、badge.ts と同じく、どの OS の分も別の OS の上でテストできる。
import { execFile } from 'node:child_process';
import { access, lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileEntry, FileRoot } from '@durun-os/sdk';

const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** フォルダの中で、隠し属性とシステム属性が付いた名前（Windows は大文字小文字を区別しないので小文字にしてある）。 */
export type Attributes = { hidden: Set<string>; system: Set<string> };

const NO_ATTRIBUTES: Attributes = { hidden: new Set(), system: new Set() };

/** 属性を読む口。Windows の dir の出力を返す。テストは偽物を渡す。 */
export type RunDir = (path: string) => Promise<string>;

// node の fs は Windows の属性を持たないので、dir /a:h と /a:s の名前だけの出力で読む。出力は UTF-8 に切り替えて受ける。
const runDir: RunDir = (path) =>
  new Promise((resolve) => {
    const script = `chcp 65001>nul & echo :H & dir /b /a:h "${path}" 2>nul & echo :S & dir /b /a:s "${path}" 2>nul`;
    execFile('cmd.exe', ['/d', '/s', '/c', `"${script}"`], { windowsVerbatimArguments: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (_e, out) => resolve(out ?? ''));
  });

/** runDir の出力（:H の行の後が hidden、:S の後が system）を名前の集合にする。 */
export const parseAttributes = (out: string): Attributes => {
  const a: Attributes = { hidden: new Set(), system: new Set() };
  let into: Set<string> | undefined;
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === ':H') into = a.hidden;
    else if (line === ':S') into = a.system;
    else if (line && into) into.add(line.toLowerCase());
  }
  return a;
};

const attributesOf = async (os: NodeJS.Platform, path: string, run: RunDir): Promise<Attributes> => {
  // cmd の引用符の中で意味を持つ文字を含むパスは、属性を読まずに隠さない側へ倒す。
  if (os !== 'win32' || /["%^&|<>]/.test(path)) return NO_ATTRIBUTES;
  return parseAttributes(await run(path));
};

/** 項目の hidden と system。Windows は属性、ほかは名前が . で始まれば hidden。 */
export const flagsOf = (os: NodeJS.Platform, name: string, a: Attributes): Pick<FileEntry, 'hidden' | 'system'> => {
  if (os !== 'win32') return name.startsWith('.') ? { hidden: true } : {};
  const key = name.toLowerCase();
  return { ...(a.hidden.has(key) ? { hidden: true } : {}), ...(a.system.has(key) ? { system: true } : {}) };
};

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
export const listDir = async (path: string, os: NodeJS.Platform = process.platform, run: RunDir = runDir): Promise<FileEntry[]> => {
  let names: string[];
  try {
    names = await readdir(path);
  } catch (e) {
    throw new Error(`${path}: ${REASONS[(e as NodeJS.ErrnoException).code ?? ''] ?? (e as Error).message}`);
  }
  const [entries, attrs] = await Promise.all([Promise.all(names.map((n) => entryOf(path, n))), attributesOf(os, path, run)]);
  return entries.filter((e): e is FileEntry => e !== undefined).map((e) => ({ ...e, ...flagsOf(os, e.name, attrs) }));
};

const readable = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/** 入口の一覧。ホームを先頭に、Windows なら読めるドライブ、それ以外は / を足す。 */
export const rootsOf = async (os: NodeJS.Platform, home: string, exists: (path: string) => Promise<boolean> = readable): Promise<FileRoot[]> => {
  const roots: FileRoot[] = [{ name: home.split(/[\\/]/).filter(Boolean).pop() ?? home, path: home }];
  if (os !== 'win32') return [...roots, { name: '/', path: '/' }];
  const drives = await Promise.all([...DRIVE_LETTERS].map(async (l) => ((await exists(`${l}:\\`)) ? { name: `${l}:`, path: `${l}:\\` } : undefined)));
  return [...roots, ...drives.filter((d): d is FileRoot => d !== undefined)];
};

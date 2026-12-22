// アプリ「エクスプローラー」に渡す、この PC のフォルダの読み。fs を読むのは、この PC の持ち主であるホストのメインだけにする。
// OS の差（ドライブ）は os を引数で受け、badge.ts と同じく、どの OS の分も別の OS の上でテストできる。
import { access, lstat, open, readdir, stat } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';
import type { FileContent, FileEntry, FileRoot } from '@durun-os/sdk';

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

const reasonOf = (path: string, e: unknown): Error => new Error(`${path}: ${REASONS[(e as NodeJS.ErrnoException).code ?? ''] ?? (e as Error).message}`);

/** フォルダの中身。フォルダ自体が読めなければ、理由を message にして reject する。 */
export const listDir = async (path: string): Promise<FileEntry[]> => {
  let names: string[];
  try {
    names = await readdir(path);
  } catch (e) {
    throw reasonOf(path, e);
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

/** 文字として返す先頭の大きさと、画像として返す全体の大きさの上限（バイト）。IPC と画面に巨大な値を流さないため。 */
export const TEXT_LIMIT = 128 * 1024;
export const IMAGE_LIMIT = 8 * 1024 * 1024;

const startsWith = (b: Buffer, sig: string, at = 0): boolean => b.subarray(at, at + sig.length).equals(Buffer.from(sig, 'latin1'));

/** 画像かどうかは拡張子ではなく先頭のバイトで決める。SVG は文字なので拡張子で見る。 */
const imageTypeOf = (head: Buffer, path: string): string | undefined => {
  if (startsWith(head, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (startsWith(head, '\xff\xd8\xff')) return 'image/jpeg';
  if (startsWith(head, 'GIF87a') || startsWith(head, 'GIF89a')) return 'image/gif';
  if (startsWith(head, 'RIFF') && startsWith(head, 'WEBP', 8)) return 'image/webp';
  return extname(path).toLowerCase() === '.svg' && !head.includes(0) ? 'image/svg+xml' : undefined;
};

// 先頭が文字だけでできていて、NUL の有無では見分けられない形式。
const BINARY_SIGNATURES = ['%PDF-', 'PK\x03\x04'];

/**
 * 文字として読めなければ undefined。BOM つきは UTF-16、ほかは UTF-8、次に Shift_JIS で読む。
 * truncated なら、末尾で切れた 1 文字は捨てる。
 */
const decodeText = (b: Buffer, truncated: boolean): string | undefined => {
  const utf16 = startsWith(b, '\xff\xfe') ? 'utf-16le' : startsWith(b, '\xfe\xff') ? 'utf-16be' : undefined;
  if (!utf16 && (b.includes(0) || BINARY_SIGNATURES.some((s) => startsWith(b, s)))) return undefined;
  for (const encoding of utf16 ? [utf16] : ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(b, { stream: truncated });
    } catch {
      // 次の文字コードで読む。
    }
  }
  return undefined;
};

/** 先頭から最大 limit バイト。大きさは stat を信じず、読めた分で決める。 */
const readHead = async (path: string, limit: number): Promise<Buffer> => {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(limit);
    let length = 0;
    while (length < limit) {
      const { bytesRead } = await file.read(buffer, length, limit - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return buffer.subarray(0, length);
  } finally {
    await file.close();
  }
};

/** ファイルの中身。相対パスと、ふつうのファイルでないもの（パイプや装置は読むと止まる）は読まずに reject する。 */
export const readContent = async (path: string): Promise<FileContent> => {
  if (!isAbsolute(path)) throw new Error(`${path}: 絶対パスではありません`);
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('ファイルではありません');
    // 上限より 1 バイト多く読み、続きがあるかを見る。
    const head = await readHead(path, Math.min(info.size, TEXT_LIMIT) + 1);
    const mediaType = imageTypeOf(head, path);
    if (mediaType) {
      const all = info.size > IMAGE_LIMIT ? undefined : await readHead(path, IMAGE_LIMIT + 1);
      if (!all || all.length > IMAGE_LIMIT) return { kind: 'none', reason: 'tooLarge' };
      return { kind: 'image', mediaType, data: all.toString('base64') };
    }
    const truncated = head.length > TEXT_LIMIT;
    const text = decodeText(head.subarray(0, TEXT_LIMIT), truncated);
    return text === undefined ? { kind: 'none', reason: 'binary' } : { kind: 'text', text, truncated };
  } catch (e) {
    throw reasonOf(path, e);
  }
};

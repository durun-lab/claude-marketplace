// この PC のフォルダを読む capability の契約。読むだけで、ホストのメインが fs で答える。
import type { Intent } from './index.ts';

export type FileKind = 'dir' | 'file' | 'link';

/** フォルダの 1 項目。size は file 以外で 0、mtime は更新日時（ミリ秒）。hidden と system は OS の隠し属性とシステム属性（Windows 以外は名前が . で始まれば hidden）で、無ければ偽。 */
export type FileEntry = { name: string; kind: FileKind; size: number; mtime: number; hidden?: boolean; system?: boolean };

/** 左の欄に並べる入口。ホームと、Windows ならドライブ。 */
export type FileRoot = { name: string; path: string };

/** エクスプローラーの葉の Intent。target は開いているフォルダの絶対パス。 */
export type ExplorerIntent = Intent & { type: 'explorer'; target?: string };

/** capability files。失敗は reject で、理由を Error の message に入れる。 */
export type FilesHost = {
  /** 読めない項目は飛ばす。フォルダ自体が読めなければ reject する。 */
  list: (path: string) => Promise<FileEntry[]>;
  roots: () => Promise<FileRoot[]>;
  /** OS の既定のアプリで開く。 */
  openPath: (path: string) => Promise<void>;
};

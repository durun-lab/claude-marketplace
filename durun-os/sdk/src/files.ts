// この PC のフォルダを読む capability の契約。読むだけで、ホストのメインが fs で答える。
import type { Intent } from './index.ts';

export type FileKind = 'dir' | 'file' | 'link';

/** フォルダの 1 項目。size は file 以外で 0、mtime は更新日時（ミリ秒）。hidden は名前が . で始まる項目（どの OS でも）で、無ければ偽。 */
export type FileEntry = { name: string; kind: FileKind; size: number; mtime: number; hidden?: boolean };

/** 左の欄に並べる入口。ホームと、Windows ならドライブ。 */
export type FileRoot = { name: string; path: string };

/** エクスプローラーの葉の Intent。target は開いているフォルダの絶対パス。 */
export type ExplorerIntent = Intent & { type: 'explorer'; target?: string };

/**
 * ファイルの中身。文字は先頭から上限まで、画像は全部を base64 で返す。画像は <img> の data URL にだけ使う（SVG のスクリプトが動かない）。
 * none は中身を出せないもの（バイナリ、大きすぎる画像）。
 */
export type FileContent =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; mediaType: string; data: string }
  | { kind: 'none'; reason: 'binary' | 'tooLarge' };

/** capability files。失敗は reject で、理由を Error の message に入れる。 */
export type FilesHost = {
  /** 読めない項目は飛ばす。フォルダ自体が読めなければ reject する。 */
  list: (path: string) => Promise<FileEntry[]>;
  roots: () => Promise<FileRoot[]>;
  /** 絶対パスのふつうのファイルだけを読む。大きさの上限はホストが掛ける。 */
  read: (path: string) => Promise<FileContent>;
  /** OS の既定のアプリで開く。 */
  openPath: (path: string) => Promise<void>;
};

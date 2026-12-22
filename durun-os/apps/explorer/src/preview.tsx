// 右のプレビューの欄。選んだ 1 項目の名前・種類・大きさ・更新日時と、ファイルなら中身を出す（XP の「詳細」と中身の表示）。
import { useEffect, useState } from 'preact/hooks';
import type { FileContent, FileEntry, FilesHost } from '@durun-os/sdk';
import { formatSize, formatTime, kindLabel } from './model.ts';

type Loaded = { path: string; content?: FileContent; error?: string };

/** パス、大きさ、更新日時、再読み込みの合図のどれかが替わるたびに読む。古い読みの結果は捨てる。 */
const useContent = (files: FilesHost, path: string | undefined, entry: FileEntry | undefined, tick: number): Loaded | undefined => {
  const [loaded, setLoaded] = useState<Loaded>();
  const readable = entry !== undefined && entry.kind !== 'dir';
  useEffect(() => {
    if (!path || !readable) return;
    let live = true;
    files.read(path).then(
      (content) => live && setLoaded({ path, content }),
      (e: Error) => live && setLoaded({ path, error: e.message }),
    );
    return () => void (live = false);
  }, [files, path, readable, entry?.size, entry?.mtime, tick]);
  return readable && loaded?.path === path ? loaded : undefined;
};

const Content = ({ loaded, name }: { loaded: Loaded | undefined; name: string }) => {
  if (!loaded) return <div class="explorer-note">読み込み中</div>;
  const c = loaded.content;
  if (!c) return <div class="explorer-error">{loaded.error}</div>;
  // SVG も <img> で出すので、中のスクリプトは動かない。
  if (c.kind === 'image') return <img src={`data:${c.mediaType};base64,${c.data}`} alt={name} />;
  if (c.kind === 'none') return <div class="explorer-note">{c.reason === 'tooLarge' ? '大きすぎるため、プレビューできません。' : 'この種類のファイルはプレビューできません。'}</div>;
  return (
    <>
      <pre>{c.text}</pre>
      {c.truncated && <div class="explorer-note">先頭の部分だけを表示しています。</div>}
    </>
  );
};

type PreviewProps = { files: FilesHost; path: string | undefined; entry: FileEntry | undefined; name: string | undefined; selected: number; tick: number };

export const Preview = ({ files, path, entry, name, selected, tick }: PreviewProps) => {
  const loaded = useContent(files, path, entry, tick);
  if (!entry || name === undefined) {
    return (
      <aside class="explorer-preview" aria-label="プレビュー">
        <div class="explorer-note">{selected > 1 ? `${selected} 個のオブジェクトを選択しています。` : 'ファイルを選ぶと、ここに中身が出ます。'}</div>
      </aside>
    );
  }
  return (
    <aside class="explorer-preview" aria-label="プレビュー">
      <div class="explorer-preview-head">
        <div class="explorer-preview-name">{name}</div>
        <div>{kindLabel(entry)}</div>
        {entry.kind !== 'dir' && <div>サイズ: {formatSize(entry)}</div>}
        <div>更新日時: {formatTime(entry.mtime)}</div>
      </div>
      {entry.kind !== 'dir' && (
        <div class="explorer-preview-body">
          <Content key={path} loaded={loaded} name={name} />
        </div>
      )}
    </aside>
  );
};

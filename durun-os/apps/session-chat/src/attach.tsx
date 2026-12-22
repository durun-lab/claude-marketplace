// 送信欄の添付。ボタンで選んだファイルと、貼り付けた画像を受け、送る前に並べて見せる。
import { type Attachment, Button } from '@durun-os/sdk';
import { useRef } from 'preact/hooks';
import { isImage } from './attachmentModel.ts';

/** 貼り付けのうちファイルの分。文字も一緒に来たとき（表計算やワープロ）は、文字の貼り付けに任せる。 */
export const pastedFiles = (e: ClipboardEvent): File[] => {
  const data = e.clipboardData;
  return !data || data.types.includes('text/plain') ? [] : [...data.files];
};

export const AttachButton = ({ onPick }: { onPick: (files: File[]) => void }) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          onPick([...(e.currentTarget.files ?? [])]);
          // 同じファイルをもう一度選んでも change が起きるようにする。
          e.currentTarget.value = '';
        }}
      />
      <Button compact title="画像、PDF、文字だけのファイルを添える。画像は貼り付けでも添えられる" onClick={() => input.current?.click()}>
        添付
      </Button>
    </>
  );
};

type ListProps = { attachments: Attachment[]; lost: string[]; onRemove: (index: number) => void; onForget: () => void };

/** lost は、葉を休ませるか閉じる前に添えてあったもの。中身は保存していないので、付け直しを促す。 */
export const AttachmentList = ({ attachments, lost, onRemove, onForget }: ListProps) => {
  if (!attachments.length && !lost.length) return null;
  return (
    <div class="session-chat-attachments">
      {attachments.map((a, i) => (
        <span key={i} class="session-chat-chip session-chat-attachment" title={a.name}>
          {isImage(a) && <img src={`data:${a.mediaType};base64,${a.data}`} alt="" />}
          <span class="session-chat-attachname">{a.name}</span>
          <Button compact title="添付を外す" onClick={() => onRemove(i)}>
            ×
          </Button>
        </span>
      ))}
      {lost.length > 0 && (
        <span class="session-chat-lost">
          <span class="session-chat-reason" title={lost.join('\n')}>
            添付し直してください: {lost.join('、')}
          </span>
          <Button compact title="この知らせを消す" onClick={onForget}>
            ×
          </Button>
        </span>
      )}
    </div>
  );
};

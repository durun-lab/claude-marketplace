// 1 ファイルの差分。GitHub の PR の unified 表示に倣い、行番号を押すとその行の下に指摘の欄を開く。
import { Button, type DiffLine, type FileDiff, TextArea } from '@durun-os/sdk';
import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { anchorKey, anchorOf, type ReviewComment } from './model.ts';

type Edit = { comments: ReviewComment[]; save: (c: Omit<ReviewComment, 'id'>, id?: string) => void; remove: (id: string) => void };

const SIGNS: Record<DiffLine['kind'], string> = { context: ' ', add: '+', del: '-' };

const Editor = ({ initial, onSave, onCancel }: { initial: string; onSave: (body: string) => void; onCancel: () => void }) => {
  const [body, setBody] = useState(initial);
  return (
    <div class="review-editor">
      <TextArea value={body} onInput={setBody} rows={3} />
      <div class="review-editor-buttons">
        <Button compact primary disabled={!body.trim()} onClick={() => onSave(body)}>
          {initial ? '保存' : '追加'}
        </Button>
        <Button compact onClick={onCancel}>
          取消
        </Button>
      </div>
    </div>
  );
};

const CommentBox = ({ c, edit, editing, setEditing }: { c: ReviewComment; edit: Edit; editing: boolean; setEditing: (id: string | undefined) => void }) =>
  editing ? (
    <Editor initial={c.body} onSave={(body) => (edit.save({ ...c, body }, c.id), setEditing(undefined))} onCancel={() => setEditing(undefined)} />
  ) : (
    <div class="review-comment">
      <div class="review-comment-body">{c.body}</div>
      <div class="review-editor-buttons">
        <Button compact onClick={() => setEditing(c.id)}>
          直す
        </Button>
        <Button compact onClick={() => edit.remove(c.id)}>
          消す
        </Button>
      </div>
    </div>
  );

/** 行が差分から消えた指摘。会話が直した後で読み直すと起きる。送る文面には残る。 */
const Orphans = ({ list, edit }: { list: ReviewComment[]; edit: Edit }) =>
  list.length ? (
    <div class="review-orphans">
      {list.map((c) => (
        <div key={c.id} class="review-comment">
          <div class="review-comment-where">
            {c.line} 行目（差分に無い行）: {c.text}
          </div>
          <div class="review-comment-body">{c.body}</div>
          <div class="review-editor-buttons">
            <Button compact onClick={() => edit.remove(c.id)}>
              消す
            </Button>
          </div>
        </div>
      ))}
    </div>
  ) : null;

export const DiffView = ({ diff, edit }: { diff: FileDiff; edit: Edit }) => {
  const [open, setOpen] = useState<string | undefined>();
  const [editing, setEditing] = useState<string | undefined>();
  const mine = edit.comments.filter((c) => c.path === diff.path);
  const at = new Map<string, ReviewComment[]>();
  for (const c of mine) at.set(anchorKey(c.path, c.side, c.line), [...(at.get(anchorKey(c.path, c.side, c.line)) ?? []), c]);
  const shown = new Set<string>();
  if (diff.binary) return <div class="review-note">バイナリのため表示しません</div>;
  if (!diff.hunks.length) return <div class="review-note">中身の差分はありません</div>;
  const row = (l: DiffLine, i: number) => {
    const a = anchorOf(l);
    const key = a && anchorKey(diff.path, a.side, a.line);
    const here = (key && at.get(key)) || [];
    if (key) shown.add(key);
    return (
      <Fragment key={i}>
        <tr class={`review-line review-${l.kind}`}>
          <td class="review-num" title="指摘を書く" onClick={() => key && setOpen(key)}>
            {l.old ?? ''}
          </td>
          <td class="review-num" title="指摘を書く" onClick={() => key && setOpen(key)}>
            {l.new ?? ''}
          </td>
          <td class="review-code">
            <span class="review-sign">{SIGNS[l.kind]}</span>
            {l.text}
          </td>
        </tr>
        {(here.length > 0 || open === key) && a && (
          <tr class="review-thread">
            <td colSpan={3}>
              {here.map((c) => (
                <CommentBox key={c.id} c={c} edit={edit} editing={editing === c.id} setEditing={setEditing} />
              ))}
              {open === key && <Editor initial="" onSave={(body) => (edit.save({ path: diff.path, side: a.side, line: a.line, text: l.text, body }), setOpen(undefined))} onCancel={() => setOpen(undefined)} />}
            </td>
          </tr>
        )}
      </Fragment>
    );
  };
  const body = diff.hunks.map((h, hi) => (
    <tbody key={hi}>
      <tr class="review-hunk">
        <td colSpan={3}>{h.header}</td>
      </tr>
      {h.lines.map(row)}
    </tbody>
  ));
  return (
    <>
      <Orphans list={mine.filter((c) => !shown.has(anchorKey(c.path, c.side, c.line)))} edit={edit} />
      <table class="review-table">
        <colgroup>
          <col class="review-col-num" />
          <col class="review-col-num" />
          <col />
        </colgroup>
        {body}
      </table>
      {diff.truncated && <div class="review-note">長いため途中までです</div>}
    </>
  );
};

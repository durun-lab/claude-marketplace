// 1 ファイルの差分。GitHub の PR の unified 表示に倣い、行番号を押すとその行の下に指摘の欄を開く。
import { Button, type DiffLine, type FileDiff, TextArea } from '@durun-os/sdk';
import { Fragment } from 'preact';
import { anchorKey, anchorOf, type ReviewComment, startAdd, type Writing, type Writings } from './model.ts';

type Edit = { comments: ReviewComment[]; save: (c: Omit<ReviewComment, 'id'>, id?: string) => void; remove: (id: string) => void; writings: Writings; write: (w: Writings) => void };

const SIGNS: Record<DiffLine['kind'], string> = { context: ' ', add: '+', del: '-' };

/** 書きかけは保存値に置くので、葉を休ませても、ほかのファイルを見て戻っても残る。 */
const Editor = ({ edit, kind, w }: { edit: Edit; kind: keyof Writings; w: Writing }) => {
  const close = { ...edit.writings, [kind]: undefined };
  const { id, ...comment } = w;
  return (
    <div class="review-editor">
      <TextArea value={w.body} onInput={(body) => edit.write({ ...edit.writings, [kind]: { ...w, body } })} rows={3} />
      <div class="review-editor-buttons">
        <Button compact primary disabled={!w.body.trim()} onClick={() => (edit.save(comment, id), edit.write(close))}>
          {id ? '保存' : '追加'}
        </Button>
        <Button compact onClick={() => edit.write(close)}>
          取消
        </Button>
      </div>
    </div>
  );
};

const CommentBox = ({ c, edit }: { c: ReviewComment; edit: Edit }) =>
  edit.writings.fix?.id === c.id ? (
    <Editor edit={edit} kind="fix" w={edit.writings.fix} />
  ) : (
    <div class="review-comment">
      <div class="review-comment-body">{c.body}</div>
      <div class="review-editor-buttons">
        <Button compact onClick={() => edit.write({ ...edit.writings, fix: c })}>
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
  const { add } = edit.writings;
  const adding = add && anchorKey(add.path, add.side, add.line);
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
    const open = (): void => {
      if (a) edit.write(startAdd(edit.writings, { path: diff.path, side: a.side, line: a.line, text: l.text }));
    };
    return (
      <Fragment key={i}>
        <tr class={`review-line review-${l.kind}`}>
          <td class="review-num" title="指摘を書く" onClick={open}>
            {l.old ?? ''}
          </td>
          <td class="review-num" title="指摘を書く" onClick={open}>
            {l.new ?? ''}
          </td>
          <td class="review-code">
            <span class="review-sign">{SIGNS[l.kind]}</span>
            {l.text}
          </td>
        </tr>
        {(here.length > 0 || (key && adding === key)) && (
          <tr class="review-thread">
            <td colSpan={3}>
              {here.map((c) => (
                <CommentBox key={c.id} c={c} edit={edit} />
              ))}
              {add && adding === key && <Editor edit={edit} kind="add" w={add} />}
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
      {add?.path === diff.path && add.body && adding && !shown.has(adding) && <Editor edit={edit} kind="add" w={add} />}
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

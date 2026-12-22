// アーカイブとゴミ箱。一覧の切り替え、選んでいる会話を移す操作、破棄の確認。
import { Button, type Conversation, Dialog, type PlaceOp, Select } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { reasonOf, whyNot } from './model.ts';
import { type View, viewOptions } from './placesModel.ts';

export const ViewSelect = ({ list, view, onChange }: { list: Conversation[]; view: View; onChange: (v: View) => void }) => (
  <label class="session-chat-field">
    <span class="session-chat-fieldname">表示</span>
    <Select value={view} options={viewOptions(list)} onChange={(v) => onChange(v as View)} />
  </label>
);

const OPS: Record<PlaceOp, { label: string; help: string }> = {
  archive: { label: 'アーカイブ', help: '一覧から外す。動いていれば止める。いつでも戻せる' },
  trash: { label: 'ゴミ箱へ', help: '破棄する前の置き場所に移す。動いていれば止める。破棄するまでは戻せる' },
  restore: { label: '元に戻す', help: '元の場所（一覧かアーカイブ）に戻す。起動はしない' },
  discard: { label: '破棄', help: '会話を durun-os から消す。戻せない' },
};

const shownOps = (c: Conversation): PlaceOp[] => (c.place === 'trash' ? ['restore', 'discard'] : c.place === 'archive' ? ['restore', 'trash'] : ['archive', 'trash']);

const DiscardDialog = ({ c, onAnswer }: { c: Conversation; onAnswer: (ok: boolean) => void }) => (
  <div class="session-chat-modal" onKeyDown={(e) => e.key === 'Escape' && onAnswer(false)}>
    <Dialog title="会話の破棄の確認" onClose={() => onAnswer(false)} buttons={[{ label: '破棄する', onClick: () => onAnswer(true) }, { label: 'やめる', primary: true, onClick: () => onAnswer(false) }]}>
      <div class="session-chat-discard">
        <div>「{c.title}」を破棄しますか？ 元に戻せません。</div>
        <div>送信の記録を消し、担当しているタスクと外の参照は担当なしにします。コンテキストの資料とメモ、Claude Code の会話ログ、作業フォルダは残ります。</div>
      </div>
    </Dialog>
  </div>
);

/** 選んでいる会話を移す操作。できない操作は、押せない形で理由を添える。 */
export const PlaceOps = ({ c, sessions }: { c: Conversation; sessions: Sessions }) => {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = (op: PlaceOp): void => {
    setBusy(true);
    setError('');
    (op === 'discard' ? sessions.discard(c.id, { confirm: true }) : sessions[op](c.id)).catch((e: Error) => setError(reasonOf(e))).finally(() => setBusy(false));
  };
  return (
    <>
      <div class="session-chat-placeops">
        {shownOps(c).map((op) => {
          const no = whyNot(c, op);
          return (
            <Button key={op} compact disabled={busy || no !== undefined} title={no ?? OPS[op].help} onClick={() => (op === 'discard' ? setAsking(true) : run(op))}>
              {OPS[op].label}
            </Button>
          );
        })}
      </div>
      {error && <div class="session-chat-error">{error}</div>}
      {asking && <DiscardDialog c={c} onAnswer={(ok) => (setAsking(false), ok && run('discard'))} />}
    </>
  );
};

/** アーカイブかゴミ箱にある会話の、送信欄の代わり。 */
export const Placed = ({ c, sessions, fail }: { c: Conversation; sessions: Sessions; fail: (message: string) => void }) => (
  <div class="session-chat-nosend session-chat-handed">
    <span>{whyNot(c, 'send')}</span>
    <Button title={OPS.restore.help} onClick={() => void sessions.restore(c.id).catch((e: Error) => fail(reasonOf(e)))}>
      元に戻す
    </Button>
  </div>
);

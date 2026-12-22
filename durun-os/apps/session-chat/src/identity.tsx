// アカウントの身元の違いで止まっている会話の欄。覚えている身元と届いた身元を並べ、このまま続けるか、アカウントを替える。
// 別人かもしれないアカウントへ送る操作なので、何が送られるかを確認の窓で読ませ、既定のボタンは「やめる」にする。
import { type Account, Button, type Conversation, Dialog, type SeenIdentity, Select, type SwitchAccountOptions } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { continueLines, identityView, switchLine, targetOptions } from './identityModel.ts';
import { whyNot } from './model.ts';

type Asking = { title: string; ok: string; lines: string[]; account: string; opts: SwitchAccountOptions };

const ConfirmDialog = ({ asking, onAnswer }: { asking: Asking; onAnswer: (ok: boolean) => void }) => (
  <div class="session-chat-modal" onKeyDown={(e) => e.key === 'Escape' && onAnswer(false)}>
    <Dialog title={asking.title} onClose={() => onAnswer(false)} buttons={[{ label: asking.ok, onClick: () => onAnswer(true) }, { label: 'やめる', primary: true, onClick: () => onAnswer(false) }]}>
      <div class="session-chat-discard">
        {asking.lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
    </Dialog>
  </div>
);

type Props = { c: Conversation; seen: SeenIdentity; accounts: Account[]; held: number; sessions: Sessions };

export const IdentityCheck = ({ c, seen, accounts, held, sessions }: Props) => {
  const [target, setTarget] = useState('');
  const [asking, setAsking] = useState<Asking>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const view = identityView(c, seen, accounts);
  const to = accounts.find((a) => a.id === target);
  const no = whyNot(c, 'switchAccount');

  const run = async (account: string, opts: SwitchAccountOptions): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const r = await sessions.switchAccount(c.id, account, opts);
      if (r.ok) return;
      // 区分をまたぐかはサーバーが決める。またぐときだけ、送り先を読ませてから呼び直す。
      if (r.confirm === 'crossGroup' && to) return setAsking({ title: 'アカウントの切り替えの確認', ok: '替える', lines: [`${r.reason}。`, switchLine(to, held)], account, opts: { confirm: true } });
      setError(r.reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  // 開いた時点の身元を持たせる。読んでいる間に別の身元が届いたら、サーバーが断る。
  const askContinue = (): void => setAsking({ title: 'アカウントの確認', ok: '続ける', lines: continueLines(view, held), account: c.account, opts: { confirm: true, identity: seen } });
  const answer = (ok: boolean): void => {
    setAsking(undefined);
    if (ok && asking) void run(asking.account, asking.opts);
  };
  return (
    <div class="session-chat-identity" role="group" aria-label="アカウントの確認">
      <div class="session-chat-heldhead">アカウントの確認</div>
      <dl class="session-chat-identities">
        <dt>覚えている身元</dt>
        <dd>{view.known}</dd>
        <dt>届いた身元</dt>
        <dd>{view.seen}</dd>
      </dl>
      {view.settled && <div>アカウント「{view.account}」の身元は、ほかの会話で確かめて覚え直してあります。この会話の送信は、確かめるまで待たせます。</div>}
      <div class="session-chat-identityrow">
        <Button compact disabled={busy} title="届いた身元のアカウントで、この会話を続ける。送る前に確かめる" onClick={askContinue}>
          このまま続ける
        </Button>
        <div class="session-chat-identityswitch">
          <label class="session-chat-identityswitch">
            <span class="session-chat-fieldname">別のアカウント</span>
            <Select value={target} options={targetOptions(c, accounts)} onChange={setTarget} disabled={busy} />
          </label>
          <Button compact disabled={busy || !to || no !== undefined} title={no ?? (to ? 'このアカウントで会話を続ける' : '替える先を選ぶと押せます')} onClick={() => void run(target, {})}>
            替える
          </Button>
        </div>
      </div>
      {to && <div>{switchLine(to, held)}</div>}
      {error && <div class="session-chat-error" role="alert">{error}</div>}
      {asking && <ConfirmDialog asking={asking} onAnswer={answer} />}
    </div>
  );
};

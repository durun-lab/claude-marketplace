// 会話のアカウントを替える操作。見出しから開く欄と「アカウントの確認」の欄が、同じ部品を使う。
// 会話の中身を別のアカウントへ送る操作なので、区分をまたぐときは確認の窓で読ませ、既定のボタンは「やめる」にする。
import { type Account, Button, type Conversation, Dialog, LinkButton, Select, type SwitchAccountOptions } from '@durun-os/sdk';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { afterSwitch, notReady, switchLine, targetOptions } from './identityModel.ts';
import { accountLabel, whyNot } from './model.ts';

type Asking = { title: string; ok: string; lines: string[]; account: string; opts: SwitchAccountOptions };

const ConfirmDialog = ({ asking, onAnswer }: { asking: Asking; onAnswer: (ok: boolean) => void }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector<HTMLElement>('.is-default')?.focus(), []);
  return (
    <div class="session-chat-modal" ref={box} onKeyDown={(e) => e.key === 'Escape' && onAnswer(false)}>
      <Dialog title={asking.title} onClose={() => onAnswer(false)} buttons={[{ label: asking.ok, onClick: () => onAnswer(true) }, { label: 'やめる', primary: true, onClick: () => onAnswer(false) }]}>
        <div class="session-chat-discard">
          {asking.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      </Dialog>
    </div>
  );
};

type UseProps = { c: Conversation; accounts: Account[]; held: number; sessions: Sessions; done?: () => void };

/** 替える先の選択、呼び出し、確認の窓の状態。done は替え終えたときに呼ぶ。 */
export const useAccountSwitch = ({ c, accounts, held, sessions, done }: UseProps) => {
  const [target, setTarget] = useState('');
  const [asking, ask] = useState<Asking>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const to = accounts.find((a) => a.id === target);

  const run = async (account: string, opts: SwitchAccountOptions): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const r = await sessions.switchAccount(c.id, account, opts);
      if (r.ok) return done?.();
      // 区分をまたぐかはサーバーが決める。またぐときだけ、送り先を読ませてから呼び直す。
      if (r.confirm === 'crossGroup' && to) return ask({ title: 'アカウントの切り替えの確認', ok: '替える', lines: [`${r.reason}。`, switchLine(to, held)], account, opts: { confirm: true } });
      setError(r.reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const answer = (ok: boolean): void => {
    ask(undefined);
    if (ok && asking) void run(asking.account, asking.opts);
  };
  return { c, accounts, held, to, target, setTarget, busy, error, ask, run, dialog: asking && <ConfirmDialog asking={asking} onAnswer={answer} /> };
};

export type AccountSwitch = ReturnType<typeof useAccountSwitch>;

export const SwitchRow = ({ s }: { s: AccountSwitch }) => {
  const no = whyNot(s.c, 'switchAccount');
  return (
    <div class="session-chat-identityswitch">
      <label class="session-chat-identityswitch">
        <span class="session-chat-fieldname">別のアカウント</span>
        <Select value={s.target} options={targetOptions(s.c, s.accounts)} onChange={s.setTarget} disabled={s.busy} />
      </label>
      <Button compact disabled={s.busy || !s.to || no !== undefined} title={no ?? (s.to ? 'このアカウントで会話を続ける' : '替える先を選ぶと押せます')} onClick={() => void s.run(s.target, {})}>
        替える
      </Button>
    </div>
  );
};

/** 選んだ先へ替えると起きることと、替えられなかった理由。 */
export const SwitchNotes = ({ s }: { s: AccountSwitch }) => {
  const warning = s.to && notReady(s.to);
  return (
    <>
      {s.to && <div>{switchLine(s.to, s.held)}</div>}
      {s.to && <div>{afterSwitch(s.held)}</div>}
      {warning && <div class="session-chat-warning">{warning}</div>}
      {s.error && (
        <div class="session-chat-error" role="alert">
          {s.error}
        </div>
      )}
      {s.dialog}
    </>
  );
};

/** 見出しの下に開く欄。替えられない間も開き、理由を出す。 */
export const AccountPanel = ({ close, ...props }: Omit<UseProps, 'done'> & { close: () => void }) => {
  const s = useAccountSwitch({ ...props, done: close });
  const now = accountLabel(props.c, props.accounts);
  const no = whyNot(props.c, 'switchAccount');
  return (
    <div class="session-chat-identity session-chat-accountpanel" role="group" aria-label="アカウントの切り替え" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div class="session-chat-accounthead">
        <span class="session-chat-heldhead">アカウントの切り替え</span>
        <LinkButton onClick={close}>閉じる</LinkButton>
      </div>
      <div class="session-chat-identityrow">
        <span>
          今のアカウント {now.text}（{now.detail}）
        </span>
        <SwitchRow s={s} />
      </div>
      {no && <div>今は替えられません。{no}</div>}
      <SwitchNotes s={s} />
    </div>
  );
};

// アカウントの身元の違いで止まっている会話の欄。覚えている身元と届いた身元を並べ、このまま続けるか、アカウントを替える。
import { type Account, Button, type Conversation, type SeenIdentity } from '@durun-os/sdk';
import { SwitchNotes, SwitchRow, useAccountSwitch } from './accountSwitch.tsx';
import type { Sessions } from './hooks.ts';
import { continueLines, identityView } from './identityModel.ts';

type Props = { c: Conversation; seen: SeenIdentity; accounts: Account[]; held: number; sessions: Sessions };

export const IdentityCheck = ({ c, seen, accounts, held, sessions }: Props) => {
  const s = useAccountSwitch({ c, accounts, held, sessions });
  const view = identityView(c, seen, accounts);
  // 開いた時点の身元を持たせる。読んでいる間に別の身元が届いたら、サーバーが断る。
  const askContinue = (): void => s.ask({ title: 'アカウントの確認', ok: '続ける', lines: continueLines(view, held), account: c.account, opts: { confirm: true, identity: seen } });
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
        <Button compact disabled={s.busy} title="届いた身元のアカウントで、この会話を続ける。送る前に確かめる" onClick={askContinue}>
          このまま続ける
        </Button>
        <SwitchRow s={s} />
      </div>
      <SwitchNotes s={s} />
    </div>
  );
};

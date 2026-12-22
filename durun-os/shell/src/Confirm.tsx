// 機器（MIDI・OSC）から confirm のコマンドを呼ばれたときと、エージェントが人間の見ている所を動かそうとしたときの確認。ui の Dialog で人間に確かめる。
import { useEffect, useState } from 'preact/hooks';
import { Dialog } from '@durun-os/sdk';
import type { AskConfirm, ConfirmAnswer } from '@durun-os/system';
import { outerWin } from './ctx.ts';

type Pending = { id?: string; title: string; done: (ok: boolean) => void };
let setPending: ((p: Pending | undefined) => void) | undefined;
let open: Pending | undefined;

/** 確認を出して答えを待つ。ほかの確認が出ている間に来た呼び出しは、連打で積み上がらないよう断る。 */
const ask = (title: string, id?: string): Promise<ConfirmAnswer> =>
  new Promise((resolve) => {
    if (open || !setPending) return resolve('busy');
    open = {
      id,
      title,
      done: (ok) => {
        open = undefined;
        setPending?.(undefined);
        resolve(ok ? 'yes' : 'no');
      },
    };
    setPending(open);
  });

export const askConfirm: AskConfirm = async (command) => (await ask(command.title)) === 'yes';

/** エージェントの操作の確認を、ホストの窓の画面で受ける。メインが待ちきれずに取り下げたら、出したままにせず閉じる。 */
export const startAgentConfirm = (): void => {
  if (outerWin() !== undefined) return;
  window.shell.confirm.onAsk((id, text) => ask(text, id));
  window.shell.confirm.onExpire((id) => {
    if (open?.id === id) open.done(false);
  });
};

export const ConfirmLayer = () => {
  const [p, set] = useState<Pending | undefined>();
  useEffect(() => {
    setPending = set;
    return () => void (setPending = undefined);
  }, []);
  useEffect(() => {
    if (!p) return;
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') p.done(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [p]);
  if (!p) return null;
  return (
    <div class="confirm-layer" data-overlay>
      <Dialog
        title="確認"
        onClose={() => p.done(false)}
        buttons={[
          { label: '実行', primary: true, onClick: () => p.done(true) },
          { label: 'やめる', onClick: () => p.done(false) },
        ]}
      >
        <div>{p.title}</div>
      </Dialog>
    </div>
  );
};

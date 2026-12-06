// 機器（MIDI・OSC）から confirm のコマンドを呼ばれたときの確認。ui の Dialog で人間に確かめる。
import { useEffect, useState } from 'preact/hooks';
import { Dialog } from '@durun-os/sdk';
import type { AskConfirm } from '@durun-os/system';

type Pending = { title: string; done: (ok: boolean) => void };
let setPending: ((p: Pending | undefined) => void) | undefined;
let open = false;

/** 確認を出して答えを待つ。ほかの確認が出ている間に来た呼び出しは、連打で積み上がらないよう断る。 */
export const askConfirm: AskConfirm = (command) =>
  new Promise((resolve) => {
    if (open || !setPending) return resolve(false);
    open = true;
    setPending({
      title: command.title,
      done: (ok) => {
        open = false;
        setPending?.(undefined);
        resolve(ok);
      },
    });
  });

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

// エージェントの操作の確認を、ホストの窓の画面に出して答えを待つ。
import { randomUUID } from 'node:crypto';
import { ipcMain, type WebContents } from 'electron';
import type { ConfirmAnswer } from '@durun-os/system/types';

/** 人間の答えを待つ上限。サーバーの待ち（30 秒）より短くし、答えが無かったことをエージェントへ返せるようにする。 */
const TIMEOUT_MS = 20_000;

export const createConfirmLink = (target: () => WebContents | undefined) => {
  const pending = new Map<string, { wc: WebContents; done: (a: ConfirmAnswer | 'late') => void }>();
  ipcMain.on('confirm:reply', (e, id: string, answer: ConfirmAnswer) => {
    const p = pending.get(id);
    if (p && e.sender === p.wc) p.done(answer);
  });

  return (text: string): Promise<ConfirmAnswer | 'late'> => {
    const wc = target();
    if (!wc || wc.isDestroyed()) return Promise.resolve('busy');
    return new Promise((resolve) => {
      const id = randomUUID();
      const done = (answer: ConfirmAnswer | 'late'): void => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        done('late');
        if (!wc.isDestroyed()) wc.send('confirm:expire', id);
      }, TIMEOUT_MS);
      pending.set(id, { wc, done });
      wc.send('confirm:ask', id, text);
    });
  };
};

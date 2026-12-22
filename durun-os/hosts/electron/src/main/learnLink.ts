// 入力の取り込みを、待っている画面とホストの窓の画面の間で渡す。MIDI と OSC を受けるのはホストの窓の画面だけなので、外へ出した窓で待っていても届くようにする。
import { ipcMain, type WebContents } from 'electron';

export const createLearnLink = (host: () => WebContents | undefined): void => {
  let waiting: WebContents | undefined;
  const tell = (): void => {
    const wc = host();
    if (wc && !wc.isDestroyed()) wc.send('learn:waiting', waiting !== undefined);
  };
  ipcMain.on('learn:wait', (e, on: boolean) => {
    if (!on && e.sender !== waiting) return;
    waiting = on ? e.sender : undefined;
    if (on) {
      e.sender.once('destroyed', () => {
        if (waiting !== e.sender) return;
        waiting = undefined;
        tell();
      });
    }
    tell();
  });
  ipcMain.on('learn:got', (e, input: unknown) => {
    if (e.sender !== host() || !waiting || waiting.isDestroyed()) return;
    waiting.send('learn:input', input);
  });
};

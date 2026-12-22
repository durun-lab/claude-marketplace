// 機器とつながるホストの窓の画面と、外へ出した窓の画面の間の橋渡し。入力の取り込みと、外の窓の葉が返すコマンドの状態を渡す。
import { ipcMain, type WebContents } from 'electron';
import type { AppStateRow } from '@durun-os/system/types';

type Views = {
  host: () => WebContents | undefined;
  /** 外へ出した窓の画面。コマンドを回す順と同じ並び。 */
  outers: () => WebContents[];
};

/** 戻り値は、外の窓の状態をホストの画面へ送り直す。画面を作り直すと、受け取っていた状態を失うため。 */
export const createDeviceLink = ({ host, outers }: Views): (() => void) => {
  const states = new Map<WebContents, AppStateRow[]>();
  const pushStates = (): void => {
    const wc = host();
    if (wc && !wc.isDestroyed()) wc.send('devices:outerStates', outers().flatMap((o) => states.get(o) ?? []));
  };
  ipcMain.on('devices:states', (e, rows: AppStateRow[]) => {
    if (!states.has(e.sender)) e.sender.once('destroyed', () => (states.delete(e.sender), pushStates()));
    states.set(e.sender, rows);
    pushStates();
  });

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
  return pushStates;
};

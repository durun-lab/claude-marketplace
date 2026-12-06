// エージェントが MCP で呼んだアプリのコマンドを、ホストの窓の画面へ渡して答えを待つ。
// 葉とアプリの登録は画面のシステム層が持つので、メインは渡すだけで、どの葉が受けるかは決めない。
import { ipcMain, type WebContents } from 'electron';
import type { CommandCall, HostReply } from '@durun-os/server/protocol';
import type { CommandOutcome } from '@durun-os/system';

/** サーバーの待ち（30 秒）より先に切り、理由を返す。 */
const TIMEOUT_MS = 25_000;

export const createCommandLink = (target: () => WebContents | undefined) => {
  const pending = new Map<string, (r: HostReply) => void>();
  ipcMain.on('command:reply', (e, id: string, outcome: CommandOutcome) => {
    const done = pending.get(id);
    if (!done || e.sender !== target()) return;
    pending.delete(id);
    done(outcome.ok ? { text: outcome.text ?? 'ok' } : { error: outcome.reason });
  });
  return (call: CommandCall): Promise<HostReply> => {
    const wc = target();
    if (!wc || wc.isDestroyed()) return Promise.resolve({ error: 'ネイティブ版の窓がまだ開いていません。' });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(call.id);
        resolve({ error: `画面が ${TIMEOUT_MS / 1000} 秒以内に答えませんでした。` });
      }, TIMEOUT_MS);
      pending.set(call.id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      wc.send('command:call', { id: call.id, sessionId: call.sessionId, command: call.command, args: call.args });
    });
  };
};

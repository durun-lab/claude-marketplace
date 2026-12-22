// エージェントが MCP で呼んだアプリのコマンドと、ホストの窓に受ける葉が無かった機器の入力を、窓の画面へ渡して答えを待つ。
// 葉とアプリの登録は画面ごとのシステム層が持つので、メインは窓を順に回すだけで、どの葉が受けるかは画面が決める。
import { randomUUID } from 'node:crypto';
import { ipcMain, type WebContents } from 'electron';
import type { CommandCall, HostReply } from '@durun-os/server/protocol';
import type { CommandOutcome } from '@durun-os/system';
import type { AgentCommandCall } from '@durun-os/system/types';

/** 窓 1 つあたりの待ち。窓を全部回っても、サーバーの待ち（30 秒）に収まる短さにする。 */
const TIMEOUT_MS = 5_000;

/**
 * targets は、ホストの窓、外の窓（木の outer の順）の順に並べた画面。キーの「手前の葉から」と同じく、いまのデスクトップを先に見る。
 * 画面が「受ける葉が無い」と答えたときだけ次の画面へ回し、同じ呼び出しを 2 つの画面で実行しない。
 */
export const createCommandLink = (targets: () => WebContents[], outers: () => WebContents[]) => {
  const pending = new Map<string, { wc: WebContents; done: (o: CommandOutcome) => void }>();
  ipcMain.on('command:reply', (e, id: string, outcome: CommandOutcome) => {
    const p = pending.get(id);
    if (!p || e.sender !== p.wc) return;
    pending.delete(id);
    p.done(outcome);
  });

  const ask = (wc: WebContents, call: AgentCommandCall): Promise<CommandOutcome> =>
    new Promise((resolve) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, reason: `画面が ${TIMEOUT_MS / 1000} 秒以内に答えませんでした。` });
      }, TIMEOUT_MS);
      pending.set(id, {
        wc,
        done: (o) => {
          clearTimeout(timer);
          resolve(o);
        },
      });
      wc.send('command:call', { ...call, id });
    });

  /** 受ける葉がある画面まで、順に回す。画面が 1 つも無ければ undefined。 */
  const goRound = async (views: WebContents[], call: AgentCommandCall): Promise<CommandOutcome | undefined> => {
    let last: CommandOutcome | undefined;
    for (const wc of views.filter((v) => !v.isDestroyed())) {
      last = await ask(wc, call);
      if (last.ok || !last.noTarget) break;
    }
    return last;
  };

  // 機器の入力は、ホストの窓の画面が先に自分の葉を探してから渡してくる。残りの外の窓だけを回す。
  ipcMain.handle('command:relay', (_e, command: string, args: Record<string, unknown>, device: NonNullable<AgentCommandCall['device']>) => goRound(outers(), { sessionId: '', command, args, device }));

  return async (call: CommandCall): Promise<HostReply> => {
    const last = await goRound(targets(), { sessionId: call.sessionId, command: call.command, args: call.args });
    if (!last) return { error: 'ネイティブ版の窓がまだ開いていません。' };
    return last.ok ? { text: last.text ?? 'ok' } : { error: last.reason };
  };
};

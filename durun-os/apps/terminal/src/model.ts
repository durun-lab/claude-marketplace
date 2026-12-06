// 端末の葉の、描画に依らない判断。
import type { PtyInfo } from '@durun-os/sdk';

/** 一覧の 1 行。会話を続けている端末は、そうと分かるように印を付ける。 */
export const rowLabel = (p: PtyInfo): string => `${p.conversation ? '会話 · ' : ''}${p.title}${p.alive ? '' : `（終了 ${p.exitCode ?? 0}）`}`;

/** 開き直したとき、Intent の端末がまだあればそれにつなぐ。サーバーを起こし直して消えていれば選び直させる。 */
export const resolveTarget = (list: readonly PtyInfo[], target: string | undefined): string | undefined => (target && list.some((p) => p.id === target) ? target : undefined);

/** 端末が終わったことを画面に書く 1 行。 */
export const exitLine = (code: number): string => `\r\n\x1b[2m[プロセスが終わりました（${code}）]\x1b[0m\r\n`;

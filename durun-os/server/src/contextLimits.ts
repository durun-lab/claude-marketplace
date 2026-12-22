// 会話が context start で会話を足すときの上限。人間が画面から始める会話には掛けない。
import type { Context } from '@durun-os/sdk/contexts';
import type { ConversationId } from '@durun-os/sdk/sessions';
import { startersOf } from './contextLinks.ts';
import { type Look, NOT_RUNNING } from './contextSummary.ts';
import type { ContextLimits } from './protocol.ts';

/** ホストが設定の値を知らせるまで使う値。設定の項目の既定値とそろえる。 */
export const DEFAULT_LIMITS: ContextLimits = { maxDepth: 2, maxRunning: 8 };

/** ホストから届いた本文を読む。整数でないか負の値は、前の値を残す。 */
export const parseContextLimits = (body: unknown, previous: ContextLimits): ContextLimits => {
  const b = body as Partial<Record<keyof ContextLimits, unknown>> | undefined;
  const read = (key: keyof ContextLimits): number => {
    const v = b?.[key];
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : previous[key];
  };
  return { maxDepth: read('maxDepth'), maxRunning: read('maxRunning') };
};

type Deps = { conversationOf: Look['conversationOf']; hasUnsent: (conversation: ConversationId) => boolean };

/**
 * 動いているか、発言を待たせている会話の数。待たせている分を数えないと、
 * 使用量の上限などで起動できない間は、いくらでも足せてしまう。
 */
const runningCount = (c: Context, deps: Deps): number =>
  c.members.filter((m) => {
    if (m.replacedBy) return false;
    const now = deps.conversationOf(m.conversation);
    return now !== undefined && !now.place && (!NOT_RUNNING.includes(now.state) || deps.hasUnsent(m.conversation));
  }).length;

/** from の会話がもう 1 つ会話を足せないなら、理由と今の値と上限を投げる。 */
export const checkContextLimits = (c: Context, from: ConversationId, limits: ContextLimits, deps: Deps): void => {
  // 深さは、人間が始めた会話を 0 として、始めた会話をさかのぼった数。引き継いだ会話は前の会話の送り手を写すので増えない。
  const depth = startersOf(c.members, from).length - 1;
  if (depth + 1 > limits.maxDepth) throw new Error(`会話を足せません。自分の深さは ${depth} で、足す会話の深さは ${depth + 1} になり、上限の ${limits.maxDepth} を超えます。仕事は自分で進めるか、依頼した会話へ context tell で相談してください。`);
  const running = runningCount(c, deps);
  if (running >= limits.maxRunning) throw new Error(`会話を足せません。このコンテキストで動いているか待機中の会話は ${running} 件で、上限の ${limits.maxRunning} 件に達しています。すでにいる会話へ context tell で任せるか、空くのを待ってください。`);
};

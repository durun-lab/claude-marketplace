// 要対応（人間の答えを待っている会話と、見ていない知らせ）の契約。数え方はホストの知らせと印（system の attention）が決め、アプリは並べるだけにする。
import type { ContextId } from './contexts.ts';
import type { ConversationId, Unwatch } from './sessions.ts';

/** waiting は許可か質問の答え待ち、failed はエラーで止まったのを見ていない、review は差分のレビューを頼まれている、done は返答が終わったのを見ていない。 */
export type AttentionKind = 'waiting' | 'undelivered' | 'failed' | 'review' | 'done';

/** title と body は OS の通知と同じ文。at は知らせた時刻（epoch ms）。 */
export type AttentionItem = { conversation: ConversationId; context?: ContextId; kind: AttentionKind; title: string; body: string; at: number };

/** 1 つの会話は needs と working のどちらか一方にだけ入る。 */
export type AttentionList = { needs: AttentionItem[]; working: { conversation: ConversationId; context?: ContextId }[] };

/** capability attention。 */
export type AttentionHost = {
  /** 今の一覧を 1 回受け、以後は変わるたびに全量を受ける。 */
  watch: (fn: (list: AttentionList) => void) => Unwatch;
  /** 会話の葉を前に出す。レビューを頼まれている会話なら、その会話の差分の葉を出す。葉が無ければ開き、コンテキストを閉じていれば開き直す（OS の通知を押したときと同じ）。 */
  reveal: (id: ConversationId) => void;
};

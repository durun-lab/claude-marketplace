// 会話が人間に頼んだ、差分のレビューの契約。サーバーもこの型を読む（型だけ）。
import type { DiffTarget } from './changes.ts';
import type { ContextId, ListPatch } from './contexts.ts';
import type { ConversationId, Delivery, ResourceWatcher, SendMessage, Unwatch } from './sessions.ts';

export type ReviewId = string;

/** 人間の答えを待っている頼み。会話ごとに 1 つで、答えると消える（答えは会話の発言として履歴に残る）。 */
export type ReviewRequest = {
  id: ReviewId;
  /** 頼んだ会話。引き継ぐと、次の会話に替わる。 */
  conversation: ConversationId;
  context: ContextId;
  /** 何を作り、どこを見てほしいか。 */
  summary: string;
  /** 見てもらう範囲。 */
  base: DiffTarget;
  at: number;
};

/** 資源 reviews の差分。 */
export type ReviewsPatch = ListPatch<ReviewRequest, ReviewId>;

/** capability reviews。 */
export type ReviewsHost = {
  watch: (w: ResourceWatcher<ReviewRequest[], ReviewsPatch>) => Unwatch;
  /** 答えを会話への発言として届け、頼みを消す。届けられなければ頼みを残し、理由を message に入れて reject する。 */
  answer: (id: ReviewId, msg: SendMessage) => Promise<Delivery>;
};

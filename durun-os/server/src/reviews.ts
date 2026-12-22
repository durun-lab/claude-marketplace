// 会話が人間に頼んだ差分のレビューの権威。答えを待っている頼みだけを会話ごとに 1 つ持ち、変わるたびに表へ書いて資源 reviews の差分を流す。
// 答えは会話の発言として届けて履歴に残すので、答え終えた頼みは持たない。
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DiffTarget } from '@durun-os/sdk/changes';
import type { ReviewRequest, ReviewsPatch } from '@durun-os/sdk/reviews';
import type { ConversationId, Delivery, SendMessage } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import { CONTEXT_CHANGED, type Contexts } from './contexts.ts';

export const REVIEWS = 'reviews';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS review_requests (
  id TEXT PRIMARY KEY, conversation TEXT NOT NULL UNIQUE, context TEXT NOT NULL, summary TEXT NOT NULL, base TEXT NOT NULL, at INTEGER NOT NULL
);`;

type Raw = Record<string, string | number | null>;
const requestOf = (r: Raw): ReviewRequest => ({ id: String(r.id), conversation: String(r.conversation), context: String(r.context), summary: String(r.summary), base: String(r.base) as DiffTarget, at: Number(r.at) });

export class NoReview extends Error {}
/** 答えを会話へ届けられなかった。頼みは残っている。 */
export class NotDelivered extends Error {}

type Options = {
  /** 会話の表と同じ SQLite。 */
  db: DatabaseSync;
  bus: Bus;
  contexts: Pick<Contexts, 'contextOf' | 'latestOf'>;
  /** 人間の発言として会話へ送る。送れない会話なら投げる。 */
  send: (conversation: ConversationId, msg: SendMessage) => Delivery;
  now?: () => number;
  newId?: () => string;
};

export const createReviews = ({ db, bus, contexts, send, now = Date.now, newId = randomUUID }: Options) => {
  db.exec(SCHEMA);
  const list = (): ReviewRequest[] => (db.prepare('SELECT * FROM review_requests ORDER BY at, rowid').all() as Raw[]).map(requestOf);
  const publish = (upsert: ReviewRequest[], remove: string[]): void => {
    if (upsert.length || remove.length) bus.publish(REVIEWS, { upsert, remove } satisfies ReviewsPatch);
  };
  const drop = (id: string): void => void db.prepare('DELETE FROM review_requests WHERE id = ?').run(id);

  /** 引き継いだ会話の頼みを次の会話へ移し、破棄した会話の頼みを消す。 */
  const follow = (): void => {
    const moved: ReviewRequest[] = [];
    const gone: string[] = [];
    for (const r of list()) {
      const conversation = contexts.latestOf(r.conversation);
      if (!contexts.contextOf(conversation)) {
        drop(r.id);
        gone.push(r.id);
      } else if (conversation !== r.conversation) {
        db.prepare('UPDATE review_requests SET conversation = ? WHERE id = ?').run(conversation, r.id);
        moved.push({ ...r, conversation });
      }
    }
    publish(moved, gone);
  };

  bus.defineResource(REVIEWS, list);
  follow();
  bus.connect((m) => {
    if (m.kind === 'event' && m.name === CONTEXT_CHANGED) follow();
  });

  const of = (conversation: ConversationId): ReviewRequest | undefined => list().find((r) => r.conversation === conversation);

  /** 頼む。答えを待っている頼みがあれば、新しい頼みに替える。 */
  const request = (conversation: ConversationId, r: { summary: string; base: DiffTarget }): { request: ReviewRequest; replaced: boolean } => {
    const context = contexts.contextOf(conversation);
    if (!context) throw new Error(`会話 ${conversation} はコンテキストに属していません`);
    const old = of(conversation);
    const row: ReviewRequest = { id: newId(), conversation, context, summary: r.summary, base: r.base, at: now() };
    if (old) drop(old.id);
    db.prepare('INSERT INTO review_requests (id, conversation, context, summary, base, at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.conversation, row.context, row.summary, row.base, row.at);
    publish([row], old ? [old.id] : []);
    return { request: row, replaced: old !== undefined };
  };

  /** 頼みを取り消す。無ければ false。 */
  const cancel = (conversation: ConversationId): boolean => {
    const r = of(conversation);
    if (!r) return false;
    drop(r.id);
    publish([], [r.id]);
    return true;
  };

  /** 答えを会話へ送り、送れたら頼みを消す。 */
  const answer = (id: string, msg: SendMessage): Delivery => {
    const r = list().find((x) => x.id === id);
    if (!r) throw new NoReview('この頼みは、もう終わっています');
    const delivery = send(r.conversation, msg);
    if (delivery.state === 'failed') throw new NotDelivered(delivery.reason ?? '送れませんでした');
    drop(id);
    publish([], [id]);
    return delivery;
  };

  return { list, request, cancel, answer };
};

export type Reviews = ReturnType<typeof createReviews>;

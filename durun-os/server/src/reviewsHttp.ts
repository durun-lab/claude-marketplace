// 頼まれたレビューに人間が答える HTTP の口。一覧は資源 reviews で配る。
import type { SendMessage } from '@durun-os/sdk/sessions';
import { REVIEW_PATHS } from './protocol.ts';
import { NoReview, NotDelivered, type Reviews } from './reviews.ts';

type Reply = { status: number; body?: unknown };

const messageOf = (body: unknown): SendMessage | undefined => {
  const b = body as Partial<SendMessage> | undefined;
  return typeof b?.clientId === 'string' && b.clientId && typeof b.text === 'string' && b.text.trim() ? { clientId: b.clientId, text: b.text } : undefined;
};

/** レビューの道でなければ undefined。会話が受けられないときの例外は、会話の道と同じ所で答えにする。 */
export const handleReviews = async (reviews: Reviews, method: string, path: string, body: () => Promise<unknown>): Promise<Reply | undefined> => {
  if (method !== 'POST' || !path.startsWith(REVIEW_PATHS.prefix)) return undefined;
  const [id, op, ...rest] = path.slice(REVIEW_PATHS.prefix.length).split('/').map(decodeURIComponent);
  if (!id || op !== 'answer' || rest.length) return { status: 404, body: { error: 'not found' } };
  const msg = messageOf(await body());
  if (!msg) return { status: 400, body: { error: 'clientId と text が要ります' } };
  try {
    return { status: 200, body: reviews.answer(id, msg) };
  } catch (e) {
    if (e instanceof NoReview) return { status: 404, body: { error: e.message } };
    if (e instanceof NotDelivered) return { status: 409, body: { error: e.message } };
    throw e;
  }
};

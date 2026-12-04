// 自分が作者の開いた PR に付いたレビューを見張り、その PR の担当セッション 1 つだけへ知らせる。
// 担当なしの PR は、セッションを起こさない。GitHub の受信箱のウィジェットが「Needs action」などで人間に見せる。
import { sendMessage } from './deliver.ts';
import { gh } from './integrations.ts';
import { type AuthoredPr, newReviews, ownerOf, reviewMessage } from './prOwner.ts';
import { state, touch } from './store.ts';

const QUERY = `{
  viewer { login }
  search(query: "is:pr is:open author:@me", type: ISSUE, first: 50) {
    nodes { ... on PullRequest { url number title reviews(last: 30) { nodes { id state body url submittedAt author { login __typename } } } } }
  }
}`;

type GhReview = { id: string; state: string; body: string; url: string; submittedAt: string | null; author: { login: string; __typename: string } | null };
type GhResult = { data: { viewer: { login: string }; search: { nodes: (Omit<AuthoredPr, 'reviews'> & { reviews: { nodes: GhReview[] } })[] } } };

const readAuthoredPrs = async (): Promise<{ me: string; prs: AuthoredPr[] }> => {
  const { data } = JSON.parse(await gh(['api', 'graphql', '-f', `query=${QUERY}`])) as GhResult;
  const prs = data.search.nodes
    .filter((p) => p.url)
    .map((p) => ({
      url: p.url,
      number: p.number,
      title: p.title,
      reviews: p.reviews.nodes.flatMap((r) =>
        r.submittedAt ? [{ id: r.id, state: r.state, body: r.body, url: r.url, submittedAt: Date.parse(r.submittedAt), author: r.author?.login ?? 'ghost', bot: r.author?.__typename === 'Bot' }] : [],
      ),
    }));
  return { me: data.viewer.login, prs };
};

/** 1 回分の見張り。知らせたレビューは id で覚え、閉じた PR の分は忘れる。初めて動いたときは、それより前のレビューを知らせない。
 * 人間が知らせを切っている間のレビューも知らせたものとして覚え、入れ直したときにまとめて届けない。 */
export const watchPrReviews = async (now = Date.now()): Promise<void> => {
  const { me, prs } = await readAuthoredPrs();
  const memo = (state.prReviews ??= { since: now, seen: {} });
  const seen: Record<string, string[]> = {};
  for (const pr of prs) {
    const before = memo.seen[pr.url] ?? [];
    const reviews = newReviews(pr, before, memo.since, me, now);
    seen[pr.url] = [...before, ...reviews.map((r) => r.id)];
    const owner = reviews.length && state.prReviewNotify !== false ? ownerOf(pr.url, state.sessions, state.prOwners) : undefined;
    if (owner) sendMessage(owner, reviewMessage(pr, reviews));
  }
  memo.seen = seen;
  touch();
};

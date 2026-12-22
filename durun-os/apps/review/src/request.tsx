// 会話に頼まれたレビュー。GitHub の「Review requested」の帯と、レビューを出すときの「Approve」に倣い、頼みの文と、指摘なしで返すボタンを出す。
import { Button, type ReviewRequest, type ReviewsHost, type ReviewsPatch } from '@durun-os/sdk';
import { useEffect, useState } from 'preact/hooks';
import { applyRequests } from './model.ts';

/** 答えを待っている頼みの一覧。初めの全量が届くまでは undefined。 */
export const useRequests = (reviews: ReviewsHost): ReviewRequest[] | undefined => {
  const [list, setList] = useState<ReviewRequest[] | undefined>();
  useEffect(() => reviews.watch({ snapshot: setList, delta: (p: ReviewsPatch) => setList((l) => applyRequests(l ?? [], p)) }), []);
  return list;
};

export const RequestBar = ({ request }: { request: ReviewRequest }) => (
  <div class="review-request">
    <span class="review-request-name">依頼</span>
    <span class="review-request-text">{request.summary}</span>
    <span class="review-request-at">{new Date(request.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
  </div>
);

/** 書いた指摘を捨てたまま返さないよう、指摘があるうちは押せない。 */
export const ApproveButton = ({ comments, no, onClick }: { comments: number; no: string | undefined; onClick: () => void }) => (
  <Button disabled={comments > 0 || no !== undefined} title={no ?? (comments ? '書いた指摘があります' : undefined)} onClick={onClick}>
    指摘なし
  </Button>
);

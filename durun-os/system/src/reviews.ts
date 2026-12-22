// アプリに渡す ctx.host.reviews。読む口は資源の購読、答える口は HTTP で、どちらもホストの link を通す。
import type { ResourceWatcher, ReviewsHost } from '@durun-os/sdk';
import type { ReviewsLink } from './types.ts';

type Resources = { watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => void };

export const reviewsHost = (link: ReviewsLink, resources: Resources): ReviewsHost => ({
  watch: (w) => resources.watch('reviews', w as ResourceWatcher<unknown, unknown>),
  answer: link.answer,
});

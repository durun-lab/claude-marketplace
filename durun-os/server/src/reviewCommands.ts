// 範囲 review の命令。アプリ「差分」と同じ名前の範囲で、答えるのはサーバー。葉が起きていなくても呼べる。
// 命令は頼んだことを記録してすぐ返り、人間の答えは会話の発言として届く。
import type { ChangeSet, DiffTarget } from '@durun-os/sdk/changes';
import { type Caller, type Command, text, type ToolResult } from './commands.ts';
import { parseCompare } from './changeRange.ts';
import { str } from './contextCommands.ts';
import type { Changes } from './changes.ts';
import type { Reviews } from './reviews.ts';

export const REVIEW_SCOPE = 'review';

const NOT_OWNED = 'durun-os が起動した会話からだけ呼べます。';
/** 要対応の行と通知に出す文なので、長い説明は資料に分けさせる。 */
const SUMMARY_MAX = 1000;

type Deps = { reviews: Pick<Reviews, 'request' | 'cancel'>; changes: Pick<Changes, 'list' | 'range' | 'fork'> };

const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

/** 見てもらう範囲。省いたときは、GitHub の PR と同じく既定のブランチとの分岐点から見せる。 */
const targetOf = async ({ changes }: Deps, conversation: string, args: Record<string, unknown>): Promise<DiffTarget> => {
  for (const k of ['from', 'to', 'base', 'compare']) if (given(args[k]) && typeof args[k] !== 'string') throw new Error(`${k} は文字列で渡してください。`);
  const [from, to, base] = [str(args.from), str(args.to), str(args.base)];
  const compare = str(args.compare);
  if (compare && (base || from || to)) throw new Error('compare は、base・from・to と一緒に渡せません。');
  if (base && (from || to)) throw new Error('base と、from・to は一緒に渡せません。');
  if (base && base !== 'head' && base !== 'branch') throw new Error('base には head か branch を渡してください。');
  if (to && !from) throw new Error('to を渡すときは from も渡してください。');
  if (compare) {
    const names = parseCompare(compare);
    if (!names) throw new Error('compare には、比較元...比較先（例: origin/main...HEAD）を渡してください。');
    return changes.fork(conversation, names.from, names.to);
  }
  if (from) return changes.range(conversation, from, to ?? 'HEAD');
  return base === 'head' ? 'head' : 'branch';
};

const countsOf = (set: ChangeSet) => ({ files: set.files.length, additions: set.files.reduce((n, f) => n + f.additions, 0), deletions: set.files.reduce((n, f) => n + f.deletions, 0) });

const request =
  (d: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    if (!caller.conversation) return text(NOT_OWNED, true);
    const summary = str(args.summary)?.trim();
    if (!summary) return text('summary（何を作り、どこを見てほしいか）を渡してください。', true);
    if (summary.length > SUMMARY_MAX) return text(`summary は ${SUMMARY_MAX} 文字までにしてください。長い説明は durun-os context open で資料にしてください。`, true);
    try {
      const base = await targetOf(d, caller.conversation, args);
      const set = await d.changes.list(caller.conversation, base);
      if (!set || set.error) return text(`差分を読めないので、頼めませんでした。${set?.error ?? ''}`, true);
      if (!set.files.length) return text(`${set.baseLabel} に変更がないので、頼めませんでした。`, true);
      const { request: r, replaced } = d.reviews.request(caller.conversation, { summary, base });
      const note = `${replaced ? '前の頼みを、この頼みに替えました。' : ''}人間の答えは、この会話への発言として届きます。待たずにターンを終えてください。`;
      return text(JSON.stringify({ id: r.id, range: set.baseLabel, ...countsOf(set), note }, null, 2));
    } catch (e) {
      return text((e as Error).message, true);
    }
  };

const cancel =
  ({ reviews }: Deps) =>
  async (caller: Caller): Promise<ToolResult> => {
    if (!caller.conversation) return text(NOT_OWNED, true);
    return reviews.cancel(caller.conversation) ? text('頼みを取り消しました。') : text('答えを待っている頼みはありません。', true);
  };

export const reviewCommands = (deps: Deps): Command[] => [
  {
    scope: REVIEW_SCOPE,
    verb: 'request',
    summary: '人間に差分のレビューを頼む。まとまった実装を終え、コミットしてから呼ぶ。すぐに返るので、呼んだらターンを終える。行への指摘か「指摘なし」が、この会話への発言として届く。頼みは会話ごとに 1 つで、もう一度頼むと替わる',
    args: {
      summary: `何を作り、どこを重点的に見てほしいか。${SUMMARY_MAX} 文字まで`,
      from: '見てほしいコミットのうち最も古いもの（例: abc1234、HEAD~2）。このコミットの変更も含める',
      to: '見てほしいコミットのうち最も新しいもの。省くと HEAD。from と一緒に渡す',
      compare: '2 つのブランチの分岐点から後ろ側を見てほしいときに、比較元...比較先の形で渡す（例: origin/main...HEAD）。分岐点より後の比較先のコミットだけを、頼んだ時点のもので見せる。base・from・to と一緒には渡せない',
      base: 'from も compare も渡さないときの範囲。branch は既定のブランチとの分岐点から未コミットの変更まで、head は未コミットの変更だけ。省くと branch',
    },
    run: request(deps),
  },
  {
    scope: REVIEW_SCOPE,
    verb: 'cancel',
    summary: 'この会話が頼んだレビューを取り消す。人間が会話で答えたときや、見てもらう必要がなくなったときに呼ぶ',
    run: cancel(deps),
  },
];

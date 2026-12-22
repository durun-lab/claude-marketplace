// エージェントが送った発言が届かなかったことを、送った会話へ発言として返す。
// context tell は送れたと答えた後でも失敗しうるので、返さないと送り手は届いたものとして待ち続ける。
import type { Sender } from '@durun-os/sdk/sessions';
import type { DeliveryRow } from './conversationStore.ts';

/** 返す発言の clientId の頭。後ろは届かなかった送信の clientId。 */
const REPORT = 'undelivered:';
/** 返す発言に載せる本文の長さ。送り手は自分の書いたものを知っているので、どれかが分かれば足りる。 */
const EXCERPT_CHARS = 200;

/** 届かなかった知らせか。知らせだけでは止まっている会話を起こさず、次に起きたときに流すために見分ける。 */
export const isReport = (d: Pick<DeliveryRow, 'clientId'>): boolean => d.clientId.startsWith(REPORT);
export const REPORT_WAITS = '会話が動いていません。次に動いたときに届きます';

type Deps = {
  delivery: (clientId: string) => DeliveryRow | undefined;
  dismiss: (row: DeliveryRow, on?: boolean) => void;
  send: (conversation: string, msg: { clientId: string; text: string }, sender: Sender) => unknown;
  /** 引き継ぎ済みなら次の会話の id。 */
  latestOf: (conversation: string) => string;
  titleOf: (conversation: string) => string | undefined;
};

const excerpt = (s: string): string => (s.length > EXCERPT_CHARS ? `${s.slice(0, EXCERPT_CHARS)}…` : s);

const reportText = (deps: Deps, row: DeliveryRow): string =>
  [`[durun-os] 会話「${deps.titleOf(row.conversation) ?? ''}」（${row.conversation}）へ送った発言は届きませんでした。`, `理由: ${row.reason ?? '分かりません'}`, '同じ発言をそのまま送り直さないでください。届かないことが続くなら、人間に伝えてください。', '送った本文:', excerpt(row.text)].join('\n');

/**
 * 送り手に返せた送信は片付けたものにする。返せなければ残り、人間の要対応に出る。
 * 返す発言も届かなければ、元の送信を戻して人間に見せる。
 */
export const createUndeliveredReport = (deps: Deps) => (row: DeliveryRow): void => {
  if (isReport(row)) {
    const origin = deps.delivery(row.clientId.slice(REPORT.length));
    if (origin) deps.dismiss(origin, false);
    return deps.dismiss(row);
  }
  if (row.sender.kind !== 'agent' || !row.sender.id) return;
  deps.dismiss(row);
  try {
    deps.send(deps.latestOf(row.sender.id), { clientId: `${REPORT}${row.clientId}`, text: reportText(deps, row) }, { kind: 'app', id: 'durun-os' });
  } catch {
    // 送り手が一覧から外れているなど、発言を受けない会話なら、人間に残す。
    deps.dismiss(row, false);
  }
};

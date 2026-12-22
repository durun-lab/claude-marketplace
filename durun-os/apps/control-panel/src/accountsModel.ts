// アカウントの分野に出す値と文。描画から分けて、素の TS で持つ。
import type { Account, AccountLogin, AccountsPatch, Conversation, ConversationsPatch, UsageWindowName } from '@durun-os/sdk';

const HOUR_MS = 3_600_000;
const WINDOWS: readonly { name: UsageWindowName; label: string; lengthMs: number }[] = [
  { name: 'fiveHour', label: '5 時間', lengthMs: 5 * HOUR_MS },
  { name: 'sevenDay', label: '7 日', lengthMs: 7 * 24 * HOUR_MS },
];

/** 選んでいる行が動かないよう、変わったアカウントは元の位置で置き換える。 */
export const applyAccounts = (list: Account[], p: AccountsPatch): Account[] => {
  const next = new Map(list.map((a) => [a.id, a]));
  for (const a of p.upsert) next.set(a.id, a);
  for (const id of p.remove) next.delete(id);
  return [...next.values()];
};

export const applyConversations = (list: Conversation[], p: ConversationsPatch): Conversation[] => {
  const next = new Map(list.map((c) => [c.id, c]));
  for (const c of p.upsert) next.set(c.id, c);
  for (const id of p.remove) next.delete(id);
  return [...next.values()];
};

/** そのアカウントを使う会話。引き継ぎ済みの会話はもう続かないので数えない。 */
export const usersOf = (list: Conversation[], account: string): { active: number; away: number } => {
  const handed = new Set(list.flatMap((c) => (c.origin?.kind === 'handover' ? [c.origin.conversation] : [])));
  const users = list.filter((c) => c.account === account && !handed.has(c.id));
  const away = users.filter((c) => c.place !== undefined).length;
  return { active: users.length - away, away };
};

const LOGIN: Record<AccountLogin, string> = { needed: '未ログイン', open: 'ログインの途中', unchecked: '未確認' };

/** 一覧の列。身元を聞けていない既定のアカウントは、ログインしているかを知らない。 */
export const loginText = (a: Account): string => (a.login ? LOGIN[a.login] : a.identity ? '確認済み' : '未確認');

export const identityText = (a: Account): string => [a.identity?.email, a.identity?.plan].filter(Boolean).join(' ') || '分からない';

/** 枠が明けた値は前の枠のものなので出さない。 */
export const usageText = (a: Account, now: number): string =>
  WINDOWS.flatMap(({ name, label, lengthMs }) => {
    const w = a.usage?.[name];
    if (!w || (w.resetsAt ?? w.seenAt + lengthMs) <= now) return [];
    return [`${label} ${w.reached ? '上限' : w.utilization === undefined ? '—' : `${Math.round(w.utilization * 100)}%`}`];
  }).join('、') || '—';

/** 選んでいるアカウントで、次に人間がすること。 */
export const nextStep = (a: Account): string => {
  if (a.kind === 'default') return '端末でいつも使う claude と同じログインです。ログインし直すときも、いつもの端末で行います。';
  if (a.login === 'needed') return 'まだログインしていません。「ログイン」で端末を開き、/login と打ってください。済んだら /exit で終えます。';
  if (a.login === 'open') return 'ログインの端末を開いています。済んだら /exit で終えてください。終えるまで、このアカウントへの送信は待たせます。';
  if (a.login === 'unchecked') return 'ログインできたかどうかは、このアカウントで会話を始めると分かります。';
  return `最後に身元を確かめたのは ${new Date(a.identity?.seenAt ?? 0).toLocaleString('ja-JP')} です。`;
};

/** 外せない理由。外せるなら undefined。決めるのはサーバーで、ここは押す前に分かる分だけを出す。 */
export const whyNotRemove = (a: Account, active: number): string | undefined => {
  if (a.kind === 'default') return '既定のアカウントは外せません。';
  if (a.login === 'open') return 'ログインの端末を終えると外せます。';
  return active ? `使っている会話が ${active} 件あります。会話のアカウントを替えるか、アーカイブすると外せます。` : undefined;
};

export const removeLines = (a: Account, away: number): string[] => [
  `「${a.label}」を一覧から外しますか？ 使うには、足し直してもう一度ログインします。`,
  ...(a.login === 'needed' ? [] : ['ログアウトはしません。先にログアウトするには、「やめる」で戻り、「ログイン」の端末で /logout と打ちます。']),
  ...(away ? [`アーカイブとゴミ箱にある会話 ${away} 件は、戻した後に別のアカウントへ替えると続けられます。`] : []),
];

/** 外した後の知らせ。残したフォルダは、人間が消せるように場所を書く。 */
export const removedText = (a: Account, left: boolean): string =>
  left ? `「${a.label}」を外しました。認証情報の入ったフォルダは残っています。消すには、データの置き場所（既定は ~/.durun-os）の accounts/${a.id} を消してください。` : `「${a.label}」を外しました。`;

/** 足せない理由。空の名前は、書く前なので理由を出さない。 */
export const nameProblem = (label: string, accounts: Account[]): string | undefined => (accounts.some((a) => a.label === label.trim()) ? '同じ名前のアカウントがあります。' : undefined);

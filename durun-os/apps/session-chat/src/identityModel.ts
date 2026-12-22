// 身元の違いで止まっている会話の欄に出す値と文。
import type { Account, Conversation, SeenIdentity } from '@durun-os/sdk';

export const HELD_BY_IDENTITY = '上の「アカウントの確認」で確かめると届きます';
const UNKNOWN = '分からない';

/** 見分けるキーはメールと組織の組なので、メールで見分けられないときだけ組織の id を添える。 */
export const identityText = (who: SeenIdentity | undefined, other: SeenIdentity | undefined): string => {
  if (!who) return UNKNOWN;
  const onlyOrganization = who.email?.toLowerCase() === other?.email?.toLowerCase() && who.organization !== other?.organization;
  const organization = who.organization && (onlyOrganization || !who.email) ? `組織 ${who.organization}` : undefined;
  return [who.email, who.plan, organization].filter(Boolean).join(' ') || UNKNOWN;
};

export type IdentityView = {
  /** アカウントの名前。 */
  account: string;
  known: string;
  seen: string;
  /** ほかの会話で確かめて、覚えている身元が届いた身元に替わっている。 */
  settled: boolean;
};

export const identityView = (c: Conversation, seen: SeenIdentity, accounts: Account[]): IdentityView => {
  const account = accounts.find((a) => a.id === c.account);
  const known = account?.identity;
  const settled = known !== undefined && known.email?.toLowerCase() === seen.email?.toLowerCase() && known.organization === seen.organization;
  return { account: account?.label ?? c.account, known: identityText(known, seen), seen: identityText(seen, known), settled };
};

const flowing = (held: number): string => (held ? `この会話のやりとりと、待たせている送信 ${held} 件` : 'この会話のやりとりと、次の送信');

/** 「このまま続ける」で起きること。 */
export const continueLines = (v: IdentityView, held: number): string[] => [
  `${flowing(held)}を、${v.seen} のアカウントへ送ります。送ったものは取り消せません。`,
  ...(v.settled ? [] : [`アカウント「${v.account}」の身元を、${v.known} から ${v.seen} に覚え直します。同じアカウントを使うほかの会話にも及びます。`]),
];

/** アカウントを替えると起きること。 */
export const switchLine = (to: Account, held: number): string => `${flowing(held)}を、アカウント「${to.label}」（身元 ${identityText(to.identity, undefined)}）へ送ります。`;

/** 替える先の選択肢。今のアカウントは除き、選び忘れたまま替えないよう、初めは選ばせない。 */
export const targetOptions = (c: Conversation, accounts: Account[]): { value: string; label: string }[] => {
  const others = accounts.filter((a) => a.id !== c.account);
  return [{ value: '', label: others.length ? '選んでください' : 'ほかのアカウントはありません' }, ...others.map((a) => ({ value: a.id, label: a.label }))];
};

// 一覧・アーカイブ・ゴミ箱の切り替えと、題名の変更に使う値。描画から分けて、素の TS で持つ。
import type { Conversation, ConversationPlace } from '@durun-os/sdk';

/** 一覧に今出している置き場所。list はどこにも移していない会話。 */
export type View = 'list' | ConversationPlace;

const VIEWS: readonly { value: View; label: string }[] = [
  { value: 'list', label: '一覧' },
  { value: 'archive', label: 'アーカイブ' },
  { value: 'trash', label: 'ゴミ箱' },
];

export const viewOf = (c: Pick<Conversation, 'place'>): View => c.place ?? 'list';

export const inView = (list: Conversation[], view: View): Conversation[] => list.filter((c) => viewOf(c) === view);

export const viewOptions = (list: Conversation[]): { value: View; label: string }[] => VIEWS.map((v) => ({ value: v.value, label: `${v.label}（${inView(list, v.value).length}）` }));

/** 人間が付けた題名のキー。サーバーがこの値を会話の title に出す。 */
export const TITLE_LABEL = 'session-chat.title';

/** 題名の欄の値を、保存する値にする。空なら消して、Claude Code の題名に戻す。変わっていなければ save を偽にする。 */
export const titleChange = (c: Pick<Conversation, 'title' | 'labels'>, text: string): { save: boolean; value?: string } => {
  const title = text.replace(/\s+/g, ' ').trim();
  if (!title) return { save: c.labels[TITLE_LABEL] !== undefined };
  return title === c.title ? { save: false } : { save: true, value: title };
};

/** 題名を変えられない理由。見るだけの会話は、付けた題名を持つ行が durun-os に無い。 */
export const whyNotRename = (c: Pick<Conversation, 'context'>): string | undefined => (c.context === undefined ? '見るだけのセッションです。引き取ると題名を変えられます' : undefined);

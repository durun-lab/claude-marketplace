// 会話の置き場所（一覧・アーカイブ・ゴミ箱）と破棄。置いている間の会話は止まっていて、読むことと戻すことだけができる。
// claude を起動せず、Claude Code の会話ログにも書かない。消すのは durun-os の表の行だけにする。
import type { Can, Conversation, ConversationPlace, PlaceOp } from '@durun-os/sdk/sessions';
import type { Contexts } from './contexts.ts';
import type { ConversationsControl } from './conversationsControl.ts';
import type { History } from './conversationsRead.ts';
import type { ConversationStore } from './conversationStore.ts';
import { NotFound, Refused } from './refusals.ts';

const PLACED: Record<ConversationPlace, string> = {
  archive: 'アーカイブした会話です。元に戻すと続けられます',
  trash: 'ゴミ箱にある会話です。元に戻すと続けられます',
};

/** アーカイブかゴミ箱にある会話の操作を断る理由。一覧にあれば undefined。 */
export const placedReason = (store: Pick<ConversationStore, 'place'>, id: string): string | undefined => {
  const p = store.place(id);
  return p && p.place !== 'discarded' ? PLACED[p.place] : undefined;
};

/** stay は一覧から外せない理由、inTable は durun-os の表にある会話か。 */
type PlaceFacts = { place?: ConversationPlace; stay?: string; inTable: boolean };

/** 置き場所の操作の可否を足す。置いている間は、ほかの操作を全部断る。 */
export const withPlace = (can: Omit<Can, PlaceOp>, { place, stay, inTable }: PlaceFacts): Can => {
  const leave: true | { no: string } = stay ? { no: stay } : true;
  if (!place) {
    return { ...can, archive: leave, trash: inTable ? leave : { no: '見るだけのセッションです。破棄できるものが無いので、アーカイブで一覧から外してください' }, restore: { no: '一覧にあります' }, discard: { no: '破棄できるのは、ゴミ箱に入れた会話だけです' } };
  }
  const no = { no: PLACED[place] };
  const others = Object.fromEntries(Object.keys(can).map((op) => [op, no])) as Omit<Can, PlaceOp>;
  if (place === 'archive') return { ...others, archive: { no: 'もうアーカイブしています' }, trash: inTable ? leave : { no: '見るだけのセッションは、ゴミ箱に入れられません' }, restore: true, discard: { no: '破棄できるのは、ゴミ箱に入れた会話だけです' } };
  return { ...others, archive: { no: 'ゴミ箱にあります。元に戻してからアーカイブしてください' }, trash: { no: 'もうゴミ箱にあります' }, restore: true, discard: leave };
};

type Deps = {
  store: ConversationStore;
  contexts: Pick<Contexts, 'forget'>;
  history: Pick<History, 'forget'>;
  control: Pick<ConversationsControl, 'exclusive' | 'hasUnsent' | 'stopOwned' | 'flush' | 'publish'>;
  /** 会話の今の値。見るだけの会話も返す。 */
  conversationOf: (id: string) => Conversation | undefined;
  now?: () => number;
};

export const createConversationPlaces = ({ store, contexts, history, control, conversationOf, now = Date.now }: Deps) => {
  const requireCan = (id: string, op: PlaceOp): void => {
    const can = conversationOf(id)?.can[op];
    if (!can) throw new NotFound(id);
    if (can !== true) throw new Refused(can.no);
  };

  /** 先に置き場所を書いて新しい発言を断ってから止める。止まり終えなければ書き戻し、動いたままの会話を一覧から隠さない。 */
  const put = (id: string, place: ConversationPlace): Promise<void> =>
    control.exclusive(id, async () => {
      requireCan(id, place);
      if (control.hasUnsent(id)) throw new Refused('届いていない発言があります。届くのを待つか、取り消してください');
      store.putPlace(id, place, now());
      control.publish(id);
      if (await control.stopOwned(id)) return;
      store.takeBack(id);
      control.publish(id);
      throw new Refused('プロセスが止まり終えませんでした');
    });

  return {
    archive: (id: string): Promise<void> => put(id, 'archive'),
    trash: (id: string): Promise<void> => put(id, 'trash'),
    /** 起動はしない。ただし、起こし直しの突き合わせで列に戻った発言があれば流す。 */
    restore: async (id: string): Promise<void> => {
      await control.exclusive(id, async () => {
        requireCan(id, 'restore');
        store.takeBack(id);
        control.publish(id);
      });
      if (!store.place(id) && control.hasUnsent(id)) control.flush(id);
    },
    discard: (id: string): Promise<void> =>
      control.exclusive(id, async () => {
        requireCan(id, 'discard');
        const touched = contexts.forget(id, () => store.forget(id, now()));
        history.forget(id);
        for (const x of [id, ...touched]) control.publish(x);
      }),
  };
};

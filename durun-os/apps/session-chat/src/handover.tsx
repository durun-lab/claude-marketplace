// 引き継いだ会話の葉。引き継ぐ前から出していた葉は次の会話に替わり、後から開いた葉は履歴を読ませて次の会話への道を出す。
import { Button, type Conversation } from '@durun-os/sdk';
import { useEffect, useRef } from 'preact/hooks';
import { followHandover, whyNot } from './model.ts';

export const HANDOVER_HELP = '引き継ぎ書を書かせてからこの会話を止め、新しい会話に同じ仕事を続けさせる。担当のタスクと外の参照も移る';

type Follow = { list: Conversation[]; shown: string; live: string | undefined; keep: (live: string) => void; show: (c: Conversation) => void };

/** live は葉の保存値に残すので、休んでいた葉やしまってあった葉も、戻ったときに次の会話へ替わる。 */
export const useFollowHandover = ({ list, shown, live: saved, keep, show }: Follow): void => {
  const live = useRef(saved);
  useEffect(() => {
    const next = followHandover(list, shown, live.current);
    if (next.live !== live.current && next.live !== undefined) {
      live.current = next.live;
      keep(next.live);
    }
    if (next.show) show(next.show);
  }, [list, shown]);
};

/** 引き継ぎ済みの会話の、送信欄の代わり。 */
export const HandedOver = ({ c, open }: { c: Conversation; open: () => void }) => (
  <div class="session-chat-nosend session-chat-handed">
    <span>{whyNot(c, 'send')}</span>
    <Button title="この葉で次の会話を出す" onClick={open}>
      次の会話を開く
    </Button>
  </div>
);

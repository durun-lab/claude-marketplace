// コンテキストを閉じる・開き直す操作。窓を片付けて戻すのはホストで、ここは頼むだけ。
import { useState } from 'preact/hooks';
import { Button } from '@durun-os/sdk';
import type { Ctx } from './index.tsx';

type Props = { ctx: Ctx; id: string; fail: (message: string) => void };

const CLOSE_HELP = 'このコンテキストの窓を片付けます。会話は止めません。開き直すと、窓が元の場所に戻ります。';
const REOPEN_HELP = '片付けた窓を元の場所に戻します。閉じている間に増えた資料は「資料」に出ます。';

/** 続けて押しても 1 回だけ頼む。 */
export const useAsk = (fail: Props['fail']) => {
  const [busy, setBusy] = useState(false);
  const ask = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    fail('');
    try {
      await run();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, ask };
};

export const CloseButton = ({ ctx, id, fail }: Props) => {
  const { busy, ask } = useAsk(fail);
  return (
    <Button compact disabled={busy} title={CLOSE_HELP} onClick={() => void ask(() => ctx.host.contexts.close(id))}>
      閉じる
    </Button>
  );
};

/** 閉じているコンテキストを選んだときの中身。done は開き直した後に呼ぶ。 */
export const Closed = ({ ctx, id, fail, done }: Props & { done: () => void }) => {
  const { busy, ask } = useAsk(fail);
  return (
    <div class="context-closed">
      <div>窓を片付けてあります。</div>
      <Button disabled={busy} title={REOPEN_HELP} onClick={() => void ask(() => ctx.host.contexts.reopen(id).then(done))}>
        開き直す
      </Button>
    </div>
  );
};

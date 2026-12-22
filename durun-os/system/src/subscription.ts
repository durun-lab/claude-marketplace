// アプリの購読の解除。葉を閉じるときの一括の解除に載せ、アプリが先に外すこともできるようにする。
import type { Unwatch } from '@durun-os/sdk';

/** stop を register に載せ、アプリに渡す解除の関数を返す。外した後は stop を放し、葉が開いている間も受け手を残さない。 */
export const subscription = (register: (dispose: () => void) => void, stop: () => void): Unwatch => {
  let held: (() => void) | undefined = stop;
  const end = (): void => {
    const run = held;
    held = undefined;
    run?.();
  };
  register(end);
  return end;
};

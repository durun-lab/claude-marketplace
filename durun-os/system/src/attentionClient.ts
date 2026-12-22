// 知らせと印の画面側の写し。決めるのはメインで、ここは届いた値をシェルとアプリに読ませるだけ。
import type { AttentionHost } from '@durun-os/sdk';
import { type AttentionView, emptyAttention } from './attention.ts';
import { subscription } from './subscription.ts';

let view: AttentionView = emptyAttention();
const listeners = new Set<() => void>();
const set = (v: AttentionView): void => {
  view = v;
  for (const fn of [...listeners]) fn();
};

export const startAttention = (): void => {
  window.shell.attention.on(set);
  void window.shell.attention.get().then(set);
};

export const attentionView = (): AttentionView => view;

/** 値が変わったら呼ぶ。戻り値で解除する。 */
export const onAttention = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const attentionHost = (register: (dispose: () => void) => void): AttentionHost => ({
  watch: (fn) => {
    const stop = subscription(register, onAttention(() => fn(view.list)));
    fn(view.list);
    return stop;
  },
  reveal: (id) => window.shell.attention.reveal(id),
});

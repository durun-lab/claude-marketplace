// 葉の印の写し。決めるのはメインで、ここは届いた印を枠の見出しとタスクバーに描くだけ。
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { LeafMark, Marks } from '@durun-os/system';

let marks: Marks = {};
const listeners = new Set<() => void>();
const set = (m: Marks): void => {
  marks = m;
  for (const fn of listeners) fn();
};

export const startAttention = (): void => {
  window.shell.attention.on(set);
  void window.shell.attention.get().then(set);
};

export const useMarks = (): Marks => {
  const [m, setM] = useState(marks);
  useEffect(() => {
    const fn = (): void => setM(marks);
    listeners.add(fn);
    fn();
    return () => void listeners.delete(fn);
  }, []);
  return m;
};

const LABEL = { working: '作業中', waiting: '答え待ち' } as const;

/** 砂時計。XP と 98 の「待ち」の形に合わせ、画像を持たずに描く。 */
const Hourglass = () => (
  <svg viewBox="0 0 8 10" width="8" height="10" aria-hidden="true">
    <path d="M0.5 0.5h7v1.5L4.8 5l2.7 3v1.5h-7V8l2.7-3L0.5 2z" fill="#fff" stroke="#000" stroke-width="1" />
    <path d="M2 2h4L4 4.2zM2 8.5L4 6.6l2 1.9z" fill="#c08a00" />
  </svg>
);

/** アイコンの右下に重ねる印（Windows のタスクバーの重ねるアイコンと同じ置き方）。 */
export const MarkIcon = ({ icon, mark }: { icon: ComponentChildren; mark: LeafMark | undefined }) => {
  const state = mark?.state;
  if (!state) return <>{icon}</>;
  return (
    <span class="att-icon" title={LABEL[state]}>
      {icon}
      <span class={`att-badge att-${state}`}>{state === 'waiting' ? '!' : <Hourglass />}</span>
    </span>
  );
};

/** タスクバーのボタンの説明に添える文。 */
export const markTitle = (mark: LeafMark | undefined): string | undefined => {
  const parts = [mark?.state && LABEL[mark.state], mark?.alert && '見ていない知らせ'].filter(Boolean);
  return parts.length ? parts.join('・') : undefined;
};

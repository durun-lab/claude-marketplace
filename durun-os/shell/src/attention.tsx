// 知らせと印を、枠の見出しとタスクバーに描く。決めるのはメインで、届いた値の写しは system の attentionClient が持つ。
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { attentionView, type AttentionView, type LeafMark, type Marks, onAttention } from '@durun-os/system';

const useAttention = (): AttentionView => {
  const [v, setV] = useState(attentionView);
  useEffect(() => {
    const fn = (): void => setV(attentionView());
    fn();
    return onAttention(fn);
  }, []);
  return v;
};

export const useMarks = (): Marks => useAttention().marks;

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

/** 通知領域の件数（Windows のアクション センターのアイコンの数と同じ置き方）。0 件でも置き、押す場所を動かさない。 */
export const AttentionCount = () => {
  const { needs, working } = useAttention().list;
  return (
    <button type="button" class={`tray-btn tray-attention${needs.length ? ' has-needs' : ''}`} title="要対応を開く。答え待ち、送信の失敗、エラー、見ていない返答のある会話の数" onClick={() => window.shell.attention.openInbox()}>
      作業中 {working.length}・要対応 {needs.length}
    </button>
  );
};

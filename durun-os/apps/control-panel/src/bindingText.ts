// 割り当ての行を、一覧に出す文字にする。
import type { BindableCommand, Binding, BindingRow, InputSpec } from '@durun-os/sdk';

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const inputText = (i: InputSpec): string => {
  if (i.kind === 'mouse') return i.button === 'back' ? 'マウスの戻る' : 'マウスの進む';
  if (i.kind === 'osc') return `OSC ${i.address}`;
  if (i.kind !== 'midi') return i.key.split('+').map(cap).join('+');
  const where = [i.device, i.channel === undefined ? undefined : `チャンネル ${i.channel}`].filter(Boolean).join('、');
  return `MIDI ${i.msg === 'cc' ? 'CC' : 'ノート'} ${i.number}${where ? `（${where}）` : ''}`;
};

export const commandTitle = (c: BindableCommand): string => (c.app ? `${c.app}: ${c.title}` : c.title);

/** 引数も添える。「デスクトップへ切り替える（番号 3）」。 */
export const actionText = (b: Binding, commands: readonly BindableCommand[]): string => {
  const c = commands.find((x) => x.id === b.command);
  const parts = (c?.args ?? []).flatMap((a) => {
    const value = b.valueArg === a.name ? '入力の値' : b.args?.[a.name];
    return value === undefined ? [] : [`${a.title ?? a.name} ${String(value)}`];
  });
  return `${c ? commandTitle(c) : b.command}${parts.length ? `（${parts.join('、')}）` : ''}`;
};

export const sourceText = (r: BindingRow): string => (r.removed ? '削除済み' : r.source === 'user' ? 'ユーザー' : '既定');

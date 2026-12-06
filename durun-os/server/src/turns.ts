// 端末で続けた間のターンの数え方。TUI は --resume しただけで会話ログに行を足す（実物で 7 行）ので、
// 移す前に会話ログにあった項目を印にして、その後に人間が打った発言だけをターンに数える。
import type { Item } from '@durun-os/sdk/sessions';

/** 端末へ移す直前の印。会話ログにあった項目の id。 */
export type TurnMark = ReadonlySet<string>;

export const markOf = (items: readonly Pick<Item, 'id'>[]): TurnMark => new Set(items.map((i) => i.id));

/** 印の後に足された、人間の発言の数。TUI が起動のついでに書く行（文脈、内部の記録、meta の発言）は数えない。 */
export const turnsAfter = (items: readonly Pick<Item, 'id' | 'kind' | 'sender'>[], mark: TurnMark): number =>
  items.filter((i) => !mark.has(i.id) && i.kind === 'user' && i.sender?.kind === 'human').length;

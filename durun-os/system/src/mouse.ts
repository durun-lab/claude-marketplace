// 窓のマウス操作の決まり。Windows の「マウスのプロパティ」に倣い、主のボタンと副のボタンを入れ替えられる。
// 素の TS に置くのは、画面の外でテストするため。

/** ドラッグと見分ける距離（px）。Windows の SM_CXDRAG の既定値。 */
export const DRAG_THRESHOLD = 4;
/** ダブルクリックの間隔（ms）と許す動き（px）。Windows の既定（500ms、SM_CXDOUBLECLK）。 */
export const DOUBLE_CLICK_MS = 500;
export const DOUBLE_CLICK_PX = 4;

/** 窓を掴んで動かす 2 通り。arrange は整列（境界を一緒に動かす、端で半分、組み替え）、plain はそのまま動かす。 */
export type MoveMode = 'arrange' | 'plain';

/** ボタン（PointerEvent.button の 0 が左、2 が右）に割り当てた動き。割り当ての無いボタンは undefined。 */
export const moveModeOf = (button: number, swapped: boolean): MoveMode | undefined => {
  if (button !== 0 && button !== 2) return undefined;
  return (button === 0) !== swapped ? 'arrange' : 'plain';
};

export type ClickMark = { key: string; time: number; x: number; y: number };

/** 前のクリックと続けて 2 回目のクリックか。同じ対象で、間隔と動きが Windows の既定に収まれば真。 */
export const isDoubleClick = (prev: ClickMark | undefined, cur: ClickMark): boolean =>
  !!prev && prev.key === cur.key && cur.time - prev.time <= DOUBLE_CLICK_MS && Math.abs(cur.x - prev.x) <= DOUBLE_CLICK_PX && Math.abs(cur.y - prev.y) <= DOUBLE_CLICK_PX;

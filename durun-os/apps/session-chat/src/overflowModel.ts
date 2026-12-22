// 道具の列に何個まで並ぶかを決める。

/** ends は先頭から並べた各項目の右端。全部入らないときは、開くボタンの幅 more を空けて入る数を返す。always は、開くボタンをいつも置くこと。 */
export const fitCount = (ends: readonly number[], width: number, more: number, always = false): number => {
  if ((ends.at(-1) ?? 0) <= width - (always ? more : 0)) return ends.length;
  const over = ends.findIndex((end) => end > width - more);
  return over < 0 ? ends.length : over;
};

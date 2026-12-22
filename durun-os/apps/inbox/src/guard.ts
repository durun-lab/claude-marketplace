// 「許す」の押し間違いを防ぐ判断。一覧が動いた直後と、許す中身が省略されて読めない間は押せなくする。
// 先行事例は、出た直後のクリックを受け付けない、ブラウザの権限やダウンロードの確認。

/** 並びが変わってから「許す」を押せるようになるまで。動いた行に気づいて手を止められる長さにする。 */
export const SETTLE_MS = 600;

type Later = (fn: () => void) => () => void;
const later: Later = (fn) => {
  const timer = setTimeout(fn, SETTLE_MS);
  return () => clearTimeout(timer);
};

/** 並びの鍵を見張る。鍵が変わった描画のうちに止め、落ち着いたら done を呼ぶ。wait は待つ口で、テストが差し替える。 */
export const createSettle = (done: () => void, wait: Later = later) => {
  let key: string | undefined;
  let settled = false;
  let cancel: (() => void) | undefined;
  return {
    see: (next: string): boolean => {
      if (next === key) return settled;
      key = next;
      settled = false;
      cancel?.();
      cancel = wait(() => {
        settled = true;
        done();
      });
      return false;
    },
    stop: (): void => cancel?.(),
  };
};

/** 行の位置を決めるもの。会話の行、その下の確認、断られた理由の行の並び。 */
export const orderKey = (rows: readonly { id: string; asks: readonly string[] }[], refused: string | undefined): string => JSON.stringify([rows.map((r) => [r.id, ...r.asks]), refused ?? '']);

/** 今「許す」を押せない理由。cut は行の要点が省略されていること、body は行に出ない中身があること、read は行を広げたこと。 */
export const allowBlock = (o: { no?: string; cut: boolean; body: boolean; read: boolean; settled: boolean }): string | undefined => {
  if (o.no !== undefined) return o.no;
  if (o.body && !o.read) return '書き込む中身があります。行を広げて読むと押せます';
  if (o.cut && !o.read) return '省略されている所があります。行を広げて全部を読むと押せます';
  return o.settled ? undefined : '一覧が動いた直後のため、少し待つと押せます';
};

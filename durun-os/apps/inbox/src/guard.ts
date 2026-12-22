// 「許す」の押し間違いを防ぐ判断のうち、要対応の並びに固有の所。並びが変わった直後は押せなくする。

/** 行の位置を決めるもの。会話の行、その下の確認、断られた理由の行の並び。 */
export const orderKey = (rows: readonly { id: string; asks: readonly string[] }[], refused: string | undefined): string => JSON.stringify([rows.map((r) => [r.id, ...r.asks]), refused ?? '']);

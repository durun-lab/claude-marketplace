// 整形の限り。本文は会話が書いた信頼できない内容なので、小さい本文から大きな画面を作らせず、描画の再帰もあふれさせない。

/** 整形する本文の長さの限り（文字）。これより長い本文は原文で出す。 */
export const MAX_BODY = 200_000;
/** 1 つの本文から作る要素の限り。葉が固まらずに 1 度で描ける数にする。 */
export const MAX_NODES = 20_000;
/** 表 1 つで、足りない所を埋めて足すセルの限り。cmark-gfm の MAX_AUTOCOMPLETED_CELLS と同じ考えで、画面に描ける数まで下げる。 */
export const MAX_FILLED_CELLS = 5_000;
/** 引用と箇条書きの入れ子の限り。これより深い中身は、文字のまま段落で出す。 */
export const MAX_DEPTH = 20;
/** 強調の重なりの限り。これより深い印は文字のまま出す。 */
export const MAX_NEST = 20;
/** リンクの文と URL を探す長さの限り。閉じない括弧が並んでも、読む時間を本文の長さに比例させる。 */
export const LINK_SCAN_MAX = 2000;

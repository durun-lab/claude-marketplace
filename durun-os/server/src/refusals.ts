// 会話の操作を断るときの例外。HTTP の口が、種類ごとに決まった状態で返す。
export class NotFound extends Error {}
/** 今はできない操作。message が断る理由で、そのまま画面に出す。 */
export class Refused extends Error {}

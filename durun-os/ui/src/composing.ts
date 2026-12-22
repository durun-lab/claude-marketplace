// 日本語入力の変換中のキー。変換を確定する Enter と取り消す Esc は IME のもので、入力欄の確定ややめるとして扱わない。

type KeyLike = Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode' | 'stopPropagation'>;

/** 変換中に出る keydown の keyCode。確定の Enter で isComposing が先に下りる環境でも、この値で見分けられる。 */
const IME_KEY_CODE = 229;

/** 入力欄の keydown。変換中の Enter と Esc は、欄を囲む側（Esc で閉じる欄など）にも渡さない。 */
export const onFieldKey = (e: KeyLike, enter: () => void): void => {
  if (e.key !== 'Enter' && e.key !== 'Escape') return;
  if (e.isComposing || e.keyCode === IME_KEY_CODE) e.stopPropagation();
  else if (e.key === 'Enter') enter();
};

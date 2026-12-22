// 資料の葉の保存値。
/** rendered は整形した表示、source は Markdown の文字のままの表示。 */
export type DocView = 'rendered' | 'source';
export type DocState = { view: DocView };

/** 保存値から表示を読む。形が違えば整形した表示にする。 */
export const viewOf = (saved: unknown): DocView => ((saved as Partial<DocState> | null | undefined)?.view === 'source' ? 'source' : 'rendered');

// 送信欄の + で入る「なんでも添付」。画面上の URL・ファイルパス・資料・バッジをクリックすると、その送信欄に書き足す。
import { useEffect, useRef, useState } from 'preact/hooks';

// 書き足す値を data-attach に持つ要素と、外へのリンクと、セッションへのリンク。ほかのダッシュボードの中の画面へのリンクは、Claude が読めないので拾わない。
const ATTACHABLE = '[data-attach], a[href^="http"], a[href^="#/s/"]';
// セッションの画面へのリンク。タブの後ろにファイルなどが続くリンクは、セッションを指していないので拾わない。
const SESSION_LINK = /^#\/s\/([^/]+)(?:\/[a-z]+)?$/;

/** 拾った要素から書き足す値。セッションへのリンクは、Claude が別のセッションを指せるようセッションの id にする。 */
export const attachValueOf = (el: Element): string | undefined => {
  const value = el.getAttribute('data-attach');
  if (value) return value;
  const link = el.getAttribute('href') ?? '';
  const session = SESSION_LINK.exec(link)?.[1];
  if (session) return decodeURIComponent(session);
  return link.startsWith('http') ? (el as HTMLAnchorElement).href : undefined;
};

/** 資料をドラッグして送信欄へ落としたときに、書き足す値を運ぶ種類。 */
export const ATTACH_DRAG_TYPE = 'application/x-durun-attach';

// 番号やキーで指せる URL。PR や課題の中の別の画面（/files など）は、そこを指したいので縮めない。
const GITHUB_REF = /^(https:\/\/github\.com\/[^/]+\/[^/?#]+)\/(?:pull|issues)\/(\d+)\/?(?:[?#].*)?$/;
const JIRA_ISSUE = /^https:\/\/[^/]+\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?(?:[?#].*)?$/;

/**
 * 添付する URL を、Claude にも人間にも通じる短い形にする。
 * repos はセッションのリポジトリの URL で、その PR と Issue は #123 にする。ほかのリポジトリのものは #番号では指せないので URL のまま。JIRA の課題は PREFIX-123 にする。
 */
export const shortRef = (text: string, repos: string[]): string => {
  const gh = GITHUB_REF.exec(text);
  if (gh) return repos.some((r) => r.toLowerCase() === gh[1]?.toLowerCase()) ? `#${gh[2]}` : text;
  return JIRA_ISSUE.exec(text)?.[1] ?? text;
};

/** 添付モードを切り替えるキー。Chrome のブックマークより先に受け取る。 */
export const isAttachKey = (e: KeyboardEvent): boolean => e.metaKey && !e.shiftKey && !e.altKey && e.key === 'd';

/** at の位置に piece を入れ、前の語とは空白で区切り、続けて書けるよう後ろにも空白を足す。入れた後のカーソル位置も返す。 */
export const insertAt = (value: string, at: number, piece: string): { value: string; caret: number } => {
  const before = value.slice(0, at);
  const head = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${piece} `;
  return { value: head + value.slice(at), caret: head.length };
};

/** アプリのアイコンを重ねている送信欄。書き足す値（data-attach）を持たないアイコンなら探さない。 */
export const composerAt = (icon: HTMLElement, x: number, y: number): HTMLElement | undefined => {
  if (!icon.querySelector('[data-attach]')) return undefined;
  // 動かしているアイコン自身は除き、その下にあるものを見る。
  return document.elementsFromPoint(x, y).find((el) => !icon.contains(el))?.closest<HTMLElement>('.composer-field') ?? undefined;
};

/** アイコンの data-attach を、送信欄のカーソル位置に書き足す。入力欄の onInput に届くよう、input を起こす。 */
export const attachIcon = (icon: HTMLElement, composer: HTMLElement): void => {
  const piece = icon.querySelector('[data-attach]')?.getAttribute('data-attach');
  const input = composer.querySelector('textarea');
  if (!piece || !input) return;
  const next = insertAt(input.value, input.selectionEnd, piece);
  input.value = next.value;
  input.setSelectionRange(next.caret, next.caret);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
};

// 書き足す先は 1 つに限る。別の送信欄で入ったら、前の送信欄の添付モードを抜ける。
let stopOther: (() => void) | undefined;

// Cmd+D で添付モードに入る送信欄。最後にフォーカスした送信欄を末尾に置き、フォーカスがどこにあっても末尾のものを開く。
const openers: (() => void)[] = [];
let listening = false;

const onAttachKey = (e: KeyboardEvent): void => {
  if (!isAttachKey(e)) return;
  e.preventDefault();
  if (stopOther) stopOther();
  else openers.at(-1)?.();
};

/** 添付モードの間は、拾えるものへのクリックを横取りし、リンクを開かずに insert へ渡す。Esc で抜ける。 */
export const useAttachMode = (insert: (text: string) => void) => {
  const [on, setOn] = useState(false);
  const latest = useRef(insert);
  latest.current = insert;
  useEffect(() => {
    if (!on) return;
    const stop = () => setOn(false);
    stopOther?.();
    stopOther = stop;
    const click = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest(ATTACHABLE) : null;
      const value = el && attachValueOf(el);
      if (!value) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current(value);
    };
    // 拾えるものを押しても入力欄からフォーカスを外さず、添付と文の入力を続けられるようにする。
    const keepFocus = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest(ATTACHABLE) : null;
      if (el && attachValueOf(el)) e.preventDefault();
    };
    // 入力欄の外にフォーカスがあっても、Esc で抜ける。Cmd+D は onAttachKey が受ける。
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      stop();
    };
    document.addEventListener('click', click, true);
    document.addEventListener('mousedown', keepFocus, true);
    document.addEventListener('keydown', key);
    document.body.classList.add('is-attaching');
    return () => {
      if (stopOther === stop) stopOther = undefined;
      document.removeEventListener('click', click, true);
      document.removeEventListener('mousedown', keepFocus, true);
      document.removeEventListener('keydown', key);
      document.body.classList.remove('is-attaching');
    };
  }, [on]);
  const open = useRef(() => setOn(true)).current;
  useEffect(() => {
    if (!listening) document.addEventListener('keydown', onAttachKey);
    listening = true;
    openers.push(open);
    return () => void openers.splice(openers.indexOf(open), 1);
  }, []);
  /** 送信欄にフォーカスしたら、Cmd+D で開く先をこの送信欄にする。 */
  const focus = () => {
    openers.splice(openers.indexOf(open), 1);
    openers.push(open);
  };
  return { on, toggle: () => setOn((v) => !v), focus };
};

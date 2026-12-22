// 送信欄の / の補完。一覧はサーバーが覚えている値で、読むために claude を起動しない。
import type { Command, Conversation } from '@durun-os/sdk';
import { type RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { acceptCommand, matchCommands, moveActive, slashWord } from './composerModel.ts';
import type { Sessions } from './hooks.ts';

const CARET_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
const UNKNOWN = 'コマンドの一覧はまだ分かりません。この会話か、同じ作業フォルダの会話が一度動くと出ます';

/** 会話のコマンドの一覧。起動すると覚え直されるので、会話の状態が変わるたびに読み直す。読めるまでは undefined。 */
const useCommands = (sessions: Sessions, c: Conversation): Command[] | undefined => {
  const [list, setList] = useState<Command[]>();
  useEffect(() => {
    let stale = false;
    sessions.commands(c.id).then((l) => !stale && setList(l), () => undefined);
    return () => void (stale = true);
  }, [c.id, c.state]);
  return list;
};

type Props = { c: Conversation; sessions: Sessions; box: RefObject<HTMLDivElement>; setText: (text: string) => void };

/** 候補を出している間は、上下で選び、Enter か Tab で入れ、Esc で閉じる（Claude Code の入力欄と同じ）。 */
export const useCompletion = ({ c, sessions, box, setText }: Props) => {
  const all = useCommands(sessions, c);
  const [word, setWord] = useState<string>();
  const [active, setActive] = useState(0);
  const items = word === undefined || !all ? [] : matchCommands(all, word);
  const at = Math.min(active, items.length - 1);
  const input = (): HTMLTextAreaElement | null | undefined => box.current?.querySelector('textarea');
  const close = (): void => setWord(undefined);
  const update = (): void => {
    const el = input();
    setWord(el ? slashWord(el.value, el.selectionStart) : undefined);
    setActive(0);
  };
  const accept = (picked: Command): void => {
    const el = input();
    if (!el) return;
    const next = acceptCommand(el.value, picked.name);
    // 描き直しを待つとカーソルが末尾へ飛ぶので、値とカーソルを先に欄へ入れる。
    el.value = next.text;
    el.setSelectionRange(next.caret, next.caret);
    setText(next.text);
    close();
  };
  /** 扱ったキーなら true。変換中のキーは IME のものなので扱わない。 */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (word === undefined || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
    const picked = items[at];
    if (e.key === 'Escape') close();
    else if (!picked || e.shiftKey) return false;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive(moveActive(at, e.key === 'ArrowDown' ? 1 : -1, items.length));
    else if (e.key === 'Enter' || e.key === 'Tab') accept(picked);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (CARET_KEYS.includes(e.key)) update();
  };
  const menu = word !== undefined && all && (items.length > 0 || all.length === 0) && <Menu items={items} active={at} onPick={accept} />;
  return { menu, update, close, onKeyDown, onKeyUp };
};

/** 部品の ListBox は押すとフォーカスを奪い、選んだ行へ送らないので、同じクラスで自前に並べる。 */
const Menu = ({ items, active, onPick }: { items: Command[]; active: number; onPick: (c: Command) => void }) => {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }), [active, items[active]?.name]);
  return (
    <div class="ui-list session-chat-completion" role="listbox" aria-label="コマンドの候補" ref={list} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
      {items.length === 0 && <div class="session-chat-completion-none">{UNKNOWN}</div>}
      {items.map((c, i) => (
        <div key={c.name} class="ui-list-item" role="option" aria-selected={i === active} title={c.description} onClick={() => onPick(c)}>
          <span class="session-chat-completion-name">
            /{c.name}
            {c.argumentHint && ` ${c.argumentHint}`}
          </span>
          <span class="session-chat-completion-desc">{c.description}</span>
        </div>
      ))}
    </div>
  );
};

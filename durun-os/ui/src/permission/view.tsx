// 許可の確認の 1 行。何を許すのかを読める形で出してから、許すか断るかを選ばせる。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Button } from '../controls.tsx';
import { visibleText } from '../text.ts';
import { allowBlock, createSettle } from './guard.ts';
import type { PermissionText } from './text.ts';

/** no は今は答えられない理由、settled は useSettled の値。 */
type Props = { ask: PermissionText & { tool: string; no?: string }; busy: boolean; settled: boolean; onAnswer: (allow: boolean) => void };

/** 要点が欄に収まらず省略されているか。葉の幅で変わるので、大きさが変わるたびに測る。測るまでは省略とみなす。 */
const useCut = (line: string) => {
  const el = useRef<HTMLElement>(null);
  const [cut, setCut] = useState(true);
  useLayoutEffect(() => {
    const target = el.current;
    if (!target) return undefined;
    const measure = (): void => setCut(target.scrollWidth > target.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(target);
    return () => ro.disconnect();
  }, [line]);
  return { el, cut };
};

/** 確認の並びが落ち着いているか。並びの鍵が変わった描画から、しばらく偽になる。 */
export const useSettled = (key: string): boolean => {
  const [, redraw] = useState(0);
  const settle = useRef<ReturnType<typeof createSettle>>();
  settle.current ??= createSettle(() => redraw((n) => n + 1));
  useEffect(() => () => settle.current?.stop(), []);
  return settle.current.see(key);
};

/** 「許す」は、キーボードの勢いで押されないよう、既定のボタンにしない。 */
export const PermissionAsk = ({ ask, busy, settled, onAnswer }: Props) => {
  const { el, cut } = useCut(ask.line);
  const [read, setRead] = useState(false);
  const block = allowBlock({ no: ask.no, cut, body: ask.bodyLines !== undefined, read, settled });
  return (
    <div class="ui-ask">
      <details class="ui-ask-what" onToggle={(e) => e.currentTarget.open && setRead(true)}>
        <summary title={ask.detail}>
          <span class="ui-ask-line" ref={el}>
            <b>{visibleText(ask.tool)}</b> <code>{ask.line}</code>
          </span>
          {ask.bodyLines !== undefined && <span class="ui-ask-body">中身 {ask.bodyLines} 行</span>}
        </summary>
        <pre>{ask.detail}</pre>
      </details>
      <Button compact disabled={busy || block !== undefined} title={block} onClick={() => onAnswer(true)}>
        許す
      </Button>
      <Button compact disabled={busy || ask.no !== undefined} title={ask.no} onClick={() => onAnswer(false)}>
        断る
      </Button>
    </div>
  );
};

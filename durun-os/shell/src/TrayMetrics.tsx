// 通知領域の起動・切替・メモリ。窓のボタンが読める幅を下回るときは、縮める前にこの表示を引っ込める。
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { activeWorkspace, type LayoutDoc, type Metrics } from '@durun-os/system';
import { metricsFit } from './metricsFit.ts';

export const TrayMetrics = ({ doc, metrics }: { doc: LayoutDoc; metrics: Metrics }) => {
  const root = doc.nodes[activeWorkspace(doc).rootId];
  const count = root?.kind === 'container' && root.layout === 'free' ? root.children.length : 0;
  const el = useRef<HTMLSpanElement>(null);
  // 隠している間は測れないので、出ていたときの幅を覚える。
  const width = useRef(0);
  const [crowded, setCrowded] = useState(false);
  const measure = (): void => {
    const own = el.current;
    const tray = own?.parentElement;
    const tasks = own?.closest('.ui-taskbar')?.querySelector<HTMLElement>('.tasks');
    if (!own || !tray || !tasks) return;
    if (own.offsetWidth) width.current = own.offsetWidth + (parseFloat(getComputedStyle(tray).columnGap) || 0);
    const room = tasks.offsetWidth + (own.offsetWidth ? width.current : 0);
    setCrowded(!metricsFit(room, width.current, count));
  };
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const tasks = el.current?.closest('.ui-taskbar')?.querySelector('.tasks');
    if (!tasks) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(tasks);
    return () => observer.disconnect();
  }, [count]);
  return (
    <span ref={el} class={`tray-metrics${crowded ? ' is-crowded' : ''}`}>
      <span>起動 {metrics.startupMs ?? '—'}ms</span>
      <span>切替 {metrics.switchMs ?? '—'}ms</span>
      <span>
        {metrics.memoryMb}MB / {metrics.processes}
      </span>
    </span>
  );
};

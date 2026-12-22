// タスクバーが扱う「窓とコンテキスト」の対応。窓は自由配置の子で、中に葉をいくつも持てる。
import type { ContextId } from '@durun-os/sdk';
import { CONVERSATION_APP } from './attention.ts';
import { subtreeIds } from './tree.ts';
import type { FreeProps, LayoutDoc, LeafNode } from './types.ts';

const leavesIn = (doc: LayoutDoc, id: string): LeafNode[] =>
  subtreeIds(doc, id).flatMap((k) => {
    const n = doc.nodes[k];
    return n?.kind === 'leaf' ? [n] : [];
  });

export const hasConversation = (doc: LayoutDoc, id: string): boolean => leavesIn(doc, id).some((l) => l.app === CONVERSATION_APP);

/** 窓が指すコンテキスト。仕事の中心は会話なので会話の葉のものを先に採り、無ければほかの葉のものにする。 */
export const windowContext = (doc: LayoutDoc, id: string): ContextId | undefined => {
  const pointing = leavesIn(doc, id).filter((l) => l.intent.context);
  return (pointing.find((l) => l.app === CONVERSATION_APP) ?? pointing[0])?.intent.context;
};

/** タスクバーに並べる順。同じコンテキストの窓は、最初に現れた窓の隣へ寄せる（XP が同じプログラムのボタンを隣に置くのと同じ）。 */
export const taskOrder = (doc: LayoutDoc, windows: string[]): string[] => {
  const groups = new Map<string, string[]>();
  for (const w of windows) {
    const context = windowContext(doc, w);
    const key = context === undefined ? `window:${w}` : `context:${context}`;
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  return [...groups.values()].flat();
};

/**
 * child を手前に出した後の重なり順。group なら、同じコンテキストの窓を重なりを保ったまま child のすぐ後ろへ続ける。
 * 最小化した窓は人間がしまったものなので戻さない（macOS がアプリの窓をまとめて前に出すときと同じ）。
 */
export const raisedOrder = (doc: LayoutDoc, props: FreeProps, child: string, group?: boolean): string[] => {
  const context = group ? windowContext(doc, child) : undefined;
  const others = props.order.filter((c) => c !== child);
  const along = context === undefined ? [] : others.filter((c) => !props.minimized?.includes(c) && windowContext(doc, c) === context);
  return [...others.filter((c) => !along.includes(c)), ...along, child];
};

/** タスクバーの帯の見えている段から外れたボタンに、点滅しているものがあるか。top と bottom は帯の上端からの位置。 */
export const flashBeyond = (tasks: readonly { top: number; bottom: number; flashing: boolean }[], height: number): { up: boolean; down: boolean } => {
  const flashing = tasks.filter((t) => t.flashing);
  return { up: flashing.some((t) => t.bottom <= 0), down: flashing.some((t) => t.top >= height) };
};

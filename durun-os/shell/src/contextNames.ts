// コンテキストの名前の写し。持ち主はサーバーで、ここは届いた名前を枠の見出しとタスクバーに描くだけ。
import type { ContextId } from '@durun-os/sdk';
import { watchContextNames } from '@durun-os/system';
import { useEffect, useState } from 'preact/hooks';

let names: ReadonlyMap<ContextId, string> = new Map();
const listeners = new Set<() => void>();

export const startContextNames = (): void =>
  watchContextNames((next) => {
    names = next;
    for (const fn of listeners) fn();
  });

export const useContextNames = (): ReadonlyMap<ContextId, string> => {
  const [current, setCurrent] = useState(names);
  useEffect(() => {
    const fn = (): void => setCurrent(names);
    listeners.add(fn);
    fn();
    return () => void listeners.delete(fn);
  }, []);
  return current;
};

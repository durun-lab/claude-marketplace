// 割り当ての上書きの権威。設定と分けて bindings.json に置く（VS Code の settings.json と keybindings.json と同じ分け方）。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Binding } from '@durun-os/sdk';
import { parseBindingsDoc, readBindings } from '@durun-os/system/bindings';
import { readJson, writeJson } from './persist.ts';

export const createBindings = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'bindings.json');
  let doc = parseBindingsDoc(readJson(file));
  return {
    list: (): Binding[] => doc.bindings,
    /** 表を丸ごと置き換える。読めない行は捨てる。 */
    set: (rows: unknown): void => {
      doc = { version: 1, bindings: readBindings(rows) };
      writeJson(file, doc);
    },
  };
};

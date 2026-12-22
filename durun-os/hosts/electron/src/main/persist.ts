// レイアウトの木と、葉ごとの保存値をファイルに置く。貸し出しは一時的な権限なので保存しない。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDoc, migrate, shelvedIds, validate } from '@durun-os/system/layout';
import type { LayoutDoc } from '@durun-os/system/types';

export type SavedStates = Record<string, { version: number; value: unknown }>;

export const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

// 書きかけで落ちても前の版が残るよう、別名に書いてから置き換える。
export const writeJson = (file: string, value: unknown): void => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  renameSync(`${file}.tmp`, file);
};

export const createStore = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  const layoutFile = join(dir, 'layout.json');
  const statesFile = join(dir, 'states.json');
  const states = (readJson(statesFile) as SavedStates | undefined) ?? {};

  /** 木にも、閉じたコンテキストのしまった配置にも無い葉の保存値を捨てる。undo で閉じた葉を戻せるよう、起動のときだけ捨てる。 */
  const prune = (doc: LayoutDoc): void => {
    const shelved = new Set(shelvedIds(doc));
    const gone = Object.keys(states).filter((id) => !doc.nodes[id] && !shelved.has(id));
    for (const id of gone) delete states[id];
    if (gone.length) writeJson(statesFile, states);
  };

  const loadDoc = (): LayoutDoc => {
    const raw = readJson(layoutFile);
    const doc = raw === undefined ? undefined : migrate(raw);
    const why = doc === undefined ? undefined : validate(doc);
    if (why) console.error(`保存した木を捨てて初めの配置で開きます: ${why}`);
    const loaded = doc && !why ? (doc as LayoutDoc) : defaultDoc();
    prune(loaded);
    return loaded;
  };

  return {
    loadDoc,
    saveDoc: (doc: LayoutDoc): void => writeJson(layoutFile, doc),
    states: (): SavedStates => states,
    saveState: (leafId: string, version: number, value: unknown): void => {
      states[leafId] = { version, value };
      writeJson(statesFile, states);
    },
    dropState: (leafId: string): void => {
      if (!(leafId in states)) return;
      delete states[leafId];
      writeJson(statesFile, states);
    },
  };
};

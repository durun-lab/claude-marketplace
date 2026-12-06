// 設定の権威。値をファイルに置き、書く値はスキーマで検証する。配るのは呼び手（main.ts）がする。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest, SettingValue } from '@durun-os/sdk';
import { collectSchemas, migrateSettings, resetSetting, type SettingsDoc, valueOf, writeSetting } from '@durun-os/system/settings';
import { readJson, writeJson } from './persist.ts';

export const createSettings = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'settings.json');
  let doc: SettingsDoc = migrateSettings(readJson(file));
  // 画面がアプリの項目を知らせるまでは、システムの項目だけで検証する。
  let schemas = collectSchemas([]).schemas;

  const commit = (next: SettingsDoc | undefined): boolean => {
    if (!next || next === doc) return false;
    doc = next;
    writeJson(file, doc);
    return true;
  };

  return {
    doc: (): SettingsDoc => doc,
    /** 未設定なら既定値。 */
    get: (key: string): SettingValue | undefined => valueOf(schemas, doc.values, key),
    declare: (apps: Pick<AppManifest, 'id' | 'settings'>[]): void => {
      schemas = collectSchemas(apps).schemas;
    },
    /** 書けたら真。スキーマに無いキーや型の合わない値は書かずに偽を返す。 */
    set: (key: string, value: SettingValue): boolean => commit(writeSetting(doc, schemas, key, value)),
    reset: (key: string): boolean => commit(resetSetting(doc, key)),
  };
};

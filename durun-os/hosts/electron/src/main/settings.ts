// 設定の権威。値をファイルに置き、書く値はスキーマで検証する。配るのは呼び手（main.ts）がする。
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest, SettingValue } from '@durun-os/sdk';
import { collectSchemas, IMAGE_TYPES, isImageName, migrateSettings, resetSetting, type SettingsDoc, valueOf, writeSetting } from '@durun-os/system/settings';
import { readJson, writeJson } from './persist.ts';

/** 受ける画像の大きさの上限（バイト）。壁紙が起動のたびに読まれるので、巨大なファイルを置かせない。 */
export const IMAGE_MAX_BYTES = 32 * 1024 * 1024;

export const createSettings = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'settings.json');
  let doc: SettingsDoc = migrateSettings(readJson(file));
  // 画面がアプリの項目を知らせるまでは、システムの項目だけで検証する。
  let schemas = collectSchemas([]).schemas;

  const imageDir = (key: string): string => join(dir, 'images', key);

  /** 値が指さない画像を、その項目の置き場から消す。選び直すたびに古い画像が溜まらないため。 */
  const pruneImages = (): void => {
    for (const [key, s] of schemas) {
      if (s.type !== 'image') continue;
      const keep = doc.values[key];
      try {
        for (const name of readdirSync(imageDir(key))) if (name !== keep) rmSync(join(imageDir(key), name), { force: true });
      } catch {
        // 置き場がまだ無い項目は消すものが無い。
      }
    }
  };

  const commit = (next: SettingsDoc | undefined): boolean => {
    if (!next || next === doc) return false;
    doc = next;
    writeJson(file, doc);
    pruneImages();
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
    /** image 型の項目に画像を置いて、値にする。項目でない、種類が違う、大きすぎる、空なら偽。 */
    setImage: (key: string, type: string, bytes: Uint8Array): boolean => {
      const ext = IMAGE_TYPES[type];
      if (schemas.get(key)?.type !== 'image' || !ext || !bytes.byteLength || bytes.byteLength > IMAGE_MAX_BYTES) return false;
      const name = `${Date.now()}.${ext}`;
      mkdirSync(imageDir(key), { recursive: true });
      writeFileSync(join(imageDir(key), name), bytes);
      return commit(writeSetting(doc, schemas, key, name));
    },
    /** 画像のファイルの場所。名前が保存した形でなければ undefined。 */
    imagePath: (key: string, name: string): string | undefined => (schemas.get(key)?.type === 'image' && isImageName(name) ? join(imageDir(key), name) : undefined),
  };
};

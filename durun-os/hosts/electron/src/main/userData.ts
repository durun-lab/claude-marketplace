// ホストの保存先（Electron の userData）を、データディレクトリの下に置く。DURUN_OS_USER_DATA があればそちらが勝つ（sandbox とテストの分離）。
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const userDataDir = (env: Record<string, string | undefined>, dataDir: string): string => env.DURUN_OS_USER_DATA || join(dataDir, 'electron');

/** 旧い既定の場所から持ち越す分。キャッシュは移さない。 */
const CARRIED = ['workspace', 'Partitions'];

export type MigrateResult = 'copied' | 'skipped' | 'failed';

/**
 * 新しい場所がまだ無く、旧い場所に値があるときだけ、一度コピーする。
 * 一時の名前へ書いてから置き換えるので、途中で止まっても済んだことにならず、元は消さない。
 */
export const migrateUserData = (from: string, to: string): MigrateResult => {
  const carried = CARRIED.filter((n) => existsSync(join(from, n)));
  if (existsSync(to) || !carried.length) return 'skipped';
  const tmp = `${to}.migrating`;
  try {
    rmSync(tmp, { recursive: true, force: true });
    for (const n of carried) cpSync(join(from, n), join(tmp, n), { recursive: true });
    renameSync(tmp, to);
    return 'copied';
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    return 'failed';
  }
};

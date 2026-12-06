// 開発のときだけ。dist/apps/<id>/built.json を見て、アプリが作り直されたことを全部の画面へ知らせる。
import { existsSync, readdirSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import type { DevApp, DevInfo } from '@durun-os/system/types';

export const DEFAULT_RELOAD_LIMIT = 30;
const DEBOUNCE_MS = 60;

const readBuilt = (dist: string, id: string): DevApp | undefined => {
  try {
    return JSON.parse(readFileSync(join(dist, 'apps', id, 'built.json'), 'utf8')) as DevApp;
  } catch {
    // 置き換えの途中や、まだ作っていないアプリ。次の通知で読む。
    return undefined;
  }
};

export type DevLink = { info: () => DevInfo | undefined; stop: () => void };

/** enabled が偽なら何もしない。built は、版が変わったアプリごとに呼ぶ。 */
export const createDevLink = (o: { dist: string; enabled: boolean; reloadLimit: number; built: (app: DevApp) => void }): DevLink => {
  const dir = join(o.dist, 'apps');
  const seen = new Map<string, string>();
  const apps = (): DevApp[] => (existsSync(dir) ? readdirSync(dir).flatMap((id) => readBuilt(o.dist, id) ?? []) : []);
  if (!o.enabled) return { info: () => undefined, stop: () => undefined };
  for (const a of apps()) seen.set(a.id, a.version);
  const timers = new Map<string, NodeJS.Timeout>();
  const notify = (id: string): void => {
    const a = readBuilt(o.dist, id);
    if (!a || seen.get(id) === a.version) return;
    seen.set(id, a.version);
    o.built(a);
  };
  const watcher = existsSync(dir)
    ? watch(dir, { recursive: true }, (_ev, file) => {
        const id = file?.toString().split(/[\\/]/)[0];
        if (!id) return;
        clearTimeout(timers.get(id));
        timers.set(id, setTimeout(() => notify(id), DEBOUNCE_MS));
      })
    : undefined;
  return {
    info: () => ({ apps: apps(), reloadLimit: o.reloadLimit }),
    stop: () => watcher?.close(),
  };
};

// イベントの振り分けと、資源の版の追従。サーバーが流す BusMessage を、mount したアプリへ渡す。
// 差分は版が 1 つずつ続くときだけ渡し、飛んだら全量を取り直す。素の TS で書き、通信は link に任せる。
import type { AppEvent, ResourceSnapshot, ResourceWatcher } from '@durun-os/sdk';
import type { BusLink, BusMessage } from './types.ts';

type Watchers = Set<ResourceWatcher<unknown, unknown>>;
type Tracked = { rev?: number; loading: boolean; stale?: boolean; watchers: Watchers; queued: Extract<BusMessage, { kind: 'delta' }>[] };

export const createBusClient = (link: Pick<BusLink, 'read'>) => {
  const resources = new Map<string, Tracked>();
  const listeners = new Map<string, Set<(e: AppEvent) => void>>();
  let epoch: string | undefined;

  const trackedOf = (resource: string): Tracked => {
    let t = resources.get(resource);
    if (!t) resources.set(resource, (t = { loading: false, watchers: new Set(), queued: [] }));
    return t;
  };

  const applyDelta = (resource: string, t: Tracked, d: Extract<BusMessage, { kind: 'delta' }>): void => {
    // 手元より古い差分は読み済み。続きでなければ、間が抜けたので全量に戻る。
    if (t.rev === undefined || d.to <= t.rev) return;
    if (d.from !== t.rev) return void refresh(resource);
    t.rev = d.to;
    for (const w of t.watchers) w.delta(d.patch, d.to);
  };

  const refresh = (resource: string): void => {
    const t = trackedOf(resource);
    if (!t.watchers.size) return;
    // 読んでいる最中にもう一度求められたら、いまの読みが古い恐れがあるので、終わってから読み直す。
    if (t.loading) return void (t.stale = true);
    t.loading = true;
    t.rev = undefined;
    void link
      .read(resource)
      .catch(() => undefined)
      .then((snap) => {
        t.loading = false;
        const queued = t.queued.splice(0);
        if (t.stale) {
          t.stale = false;
          return refresh(resource);
        }
        if (!snap) return;
        t.rev = snap.rev;
        for (const w of t.watchers) w.snapshot(snap.value, snap.rev);
        // 全量を待つ間に届いた差分のうち、全量より新しいものを続けて当てる。
        for (const d of queued) applyDelta(resource, t, d);
      });
  };

  const dispatch = (e: Extract<BusMessage, { kind: 'event' }>): void => {
    const event: AppEvent = { name: e.name, source: e.source, ...(e.resource === undefined ? {} : { resource: e.resource }), ...(e.rev === undefined ? {} : { rev: e.rev }) };
    for (const app of e.to) for (const fn of listeners.get(`${app}\n${e.name}`) ?? []) fn(event);
  };

  return {
    handle: (m: BusMessage): void => {
      if (m.kind === 'hello') {
        // サーバーが起き直すと版が振り直されるので、手元の版は信用しない。
        if (epoch !== undefined && epoch !== m.epoch) for (const r of resources.keys()) refresh(r);
        epoch = m.epoch;
      } else if (m.kind === 'event') dispatch(m);
      else if (m.kind === 'reset') refresh(m.resource);
      else if (m.kind === 'delta') {
        const t = resources.get(m.resource);
        if (t?.loading) t.queued.push(m);
        else if (t) applyDelta(m.resource, t, m);
      }
    },
    read: <V>(resource: string): Promise<ResourceSnapshot<V> | undefined> => link.read(resource) as Promise<ResourceSnapshot<V> | undefined>,
    watch: (resource: string, w: ResourceWatcher<unknown, unknown>): (() => void) => {
      const t = trackedOf(resource);
      t.watchers.add(w);
      // 先に見ていた受け手にも同じ全量が届くが、値は同じなので描き直しで済む。
      t.rev = undefined;
      refresh(resource);
      return () => void t.watchers.delete(w);
    },
    /** app が name を受ける。解除の関数を返す。 */
    subscribe: (app: string, name: string, fn: (e: AppEvent) => void): (() => void) => {
      const key = `${app}\n${name}`;
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set.add(fn));
      return () => void set.delete(fn);
    },
  };
};

export type BusClient = ReturnType<typeof createBusClient>;

type Decl = { emits: readonly string[]; subscribes: readonly string[] };

/** アプリごとの events と resources。宣言していないイベントは、サーバーに送る前にここで弾く。 */
export const appBusApi = (appId: string, decl: Decl | undefined, client: BusClient, link: Pick<BusLink, 'emit'>, register: (dispose: () => void) => void) => ({
  events: {
    emit: (name: string, resource?: string): void => {
      if (!decl?.emits.includes(name)) throw new Error(`アプリ ${appId} は events.emits に ${name} を宣言していません`);
      // 通知は保存せず配り直さないので、サーバーに届かなければ捨てる。
      void link.emit(appId, name, resource).catch(() => undefined);
    },
    on: (name: string, fn: (e: AppEvent) => void): void => {
      if (!decl?.subscribes.includes(name)) throw new Error(`アプリ ${appId} は events.subscribes に ${name} を宣言していません`);
      register(client.subscribe(appId, name, fn));
    },
  },
  resources: {
    read: client.read,
    watch: (resource: string, w: ResourceWatcher<unknown, unknown>): void => register(client.watch(resource, w)),
  },
});

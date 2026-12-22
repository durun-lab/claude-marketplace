// イベントの振り分けと、資源の版の追従。サーバーが流す BusMessage を、mount したアプリへ渡す。
// 差分は版が 1 つずつ続くときだけ渡し、飛んだら全量を取り直す。素の TS で書き、通信は link に任せる。
import type { AppEvent, ResourceSnapshot, ResourceWatcher, Unwatch } from '@durun-os/sdk';
import { subscription } from './subscription.ts';
import type { BusLink, BusMessage } from './types.ts';

type Watcher = ResourceWatcher<unknown, unknown>;
type Delta = Extract<BusMessage, { kind: 'delta' }>;
/** watchers の値は、その受け手へ渡し終えた版。全量を待っている受け手は undefined。 */
type Tracked = { loading: boolean; stale?: boolean; watchers: Map<Watcher, number | undefined>; queued: Delta[] };

export const createBusClient = (link: Pick<BusLink, 'read'>) => {
  const resources = new Map<string, Tracked>();
  const listeners = new Map<string, Set<(e: AppEvent) => void>>();
  let epoch: string | undefined;

  const trackedOf = (resource: string): Tracked => {
    let t = resources.get(resource);
    if (!t) resources.set(resource, (t = { loading: false, watchers: new Map(), queued: [] }));
    return t;
  };

  const applyDelta = (resource: string, t: Tracked, d: Delta): void => {
    // 続きでない受け手が 1 つでもあれば、間が抜けたので全量に戻る。渡した版より古い差分は読み済み。
    if ([...t.watchers.values()].some((rev) => rev !== undefined && d.to > rev && d.from !== rev)) return refresh(resource);
    for (const [w, rev] of t.watchers) {
      if (rev === undefined || d.to <= rev) continue;
      t.watchers.set(w, d.to);
      w.delta(d.patch, d.to);
    }
  };

  /** 全量を読み、全量を待っている受け手にだけ渡す。ほかの受け手は、読む間も差分を受け続ける。 */
  const load = (resource: string, t: Tracked): void => {
    if (!t.watchers.size || t.loading) return;
    t.loading = true;
    void link
      .read(resource)
      .catch(() => undefined)
      .then((snap) => {
        t.loading = false;
        const queued = t.queued.splice(0);
        if (t.stale) {
          t.stale = false;
          return load(resource, t);
        }
        if (!snap) return;
        for (const [w, rev] of t.watchers) {
          if (rev !== undefined) continue;
          t.watchers.set(w, snap.rev);
          w.snapshot(snap.value, snap.rev);
        }
        // 全量を待つ間に届いた差分のうち、全量より新しいものを続けて当てる。
        for (const d of queued) applyDelta(resource, t, d);
      });
  };

  /** 手元の版を捨て、全員に全量を配り直す。 */
  const refresh = (resource: string): void => {
    const t = trackedOf(resource);
    for (const w of t.watchers.keys()) t.watchers.set(w, undefined);
    // 読んでいる最中にもう一度求められたら、いまの読みが古い恐れがあるので、終わってから読み直す。
    if (t.loading) t.stale = true;
    else load(resource, t);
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
        if (t) applyDelta(m.resource, t, m);
      }
    },
    read: <V>(resource: string): Promise<ResourceSnapshot<V> | undefined> => link.read(resource) as Promise<ResourceSnapshot<V> | undefined>,
    watch: (resource: string, w: ResourceWatcher<unknown, unknown>): (() => void) => {
      const t = trackedOf(resource);
      t.watchers.set(w, undefined);
      load(resource, t);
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
    watch: (resource: string, w: ResourceWatcher<unknown, unknown>): Unwatch => subscription(register, client.watch(resource, w)),
  },
});

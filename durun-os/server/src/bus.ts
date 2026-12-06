// アプリをまたぐイベントと、資源ごとの差分の配信。
// イベントは通知だけで保存せず、差分は資源ごとの版（rev）で続きを渡す。
import type { AppEvents, BusMessage, BusSince, ResourceSnapshot } from './protocol.ts';

/** OS 自身が出すイベントの送り手。マニフェストを持たないので宣言は照らさない。 */
export const OS_SOURCE = 'os';

const DEFAULT_HISTORY = 64;

type Delta = Extract<BusMessage, { kind: 'delta' }>;
type Resource = { rev: number; snapshot: () => unknown; log: Delta[] };

export type EmitResult = { ok: true; to: string[] } | { ok: false; status: number; error: string };

export const createBus = (opts: { history?: number; epoch?: string } = {}) => {
  // 再接続の続きは直近の差分だけで渡し、足りなければ全量に落とす。
  const limit = opts.history ?? DEFAULT_HISTORY;
  const epoch = opts.epoch ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const resources = new Map<string, Resource>();
  const apps = new Map<string, AppEvents>();
  const clients = new Set<(m: BusMessage) => void>();
  // 休んでいるアプリへ配るかを決める口。画面から起きているアプリの一覧が届くまでは全員に配る。
  let deliverable: (appId: string) => boolean = () => true;

  const broadcast = (m: BusMessage): void => {
    for (const send of clients) send(m);
  };

  const catchUp = (send: (m: BusMessage) => void, since: BusSince | undefined): void => {
    send({ kind: 'hello', epoch });
    if (!since) return;
    for (const [name, r] of resources) {
      const have = since.revs[name];
      if (have === undefined || (since.epoch === epoch && have === r.rev)) continue;
      const start = since.epoch === epoch ? r.log.findIndex((d) => d.from === have) : -1;
      if (start < 0) send({ kind: 'reset', resource: name, rev: r.rev });
      else for (const d of r.log.slice(start)) send(d);
    }
  };

  return {
    epoch,
    /** 資源を登録する。snapshot は、画面が全量を取り直すときに返す値。 */
    defineResource: (name: string, snapshot: () => unknown): void => {
      resources.set(name, { rev: 0, snapshot, log: [] });
    },
    /** 資源が変わったことを、版を 1 つ進めて差分として流す。 */
    publish: (name: string, patch: unknown): Delta => {
      const r = resources.get(name);
      if (!r) throw new Error(`資源 ${name} は登録されていません`);
      const delta: Delta = { kind: 'delta', resource: name, from: r.rev, to: r.rev + 1, patch };
      r.rev = delta.to;
      r.log.push(delta);
      if (r.log.length > limit) r.log.splice(0, r.log.length - limit);
      broadcast(delta);
      return delta;
    },
    snapshot: (name: string): ResourceSnapshot | undefined => {
      const r = resources.get(name);
      return r && { rev: r.rev, value: r.snapshot() };
    },
    /** OSC の入力を、つながっている画面へ流す。 */
    input: (address: string, value: number): void => broadcast({ kind: 'osc', address, value }),
    /** 画面が宣言を丸ごと送ってくる。 */
    declare: (list: AppEvents[]): void => {
      apps.clear();
      for (const a of list) apps.set(a.id, a);
    },
    setDeliverable: (fn: (appId: string) => boolean): void => {
      deliverable = fn;
    },
    /** source が name を出す。宣言していないイベントは弾く。 */
    emit: (source: string, name: string, resource?: string): EmitResult => {
      if (source !== OS_SOURCE) {
        const a = apps.get(source);
        if (!a) return { ok: false, status: 404, error: `アプリ ${source} の宣言がありません` };
        if (!a.emits.includes(name)) return { ok: false, status: 403, error: `アプリ ${source} は events.emits に ${name} を宣言していません` };
      }
      // 出した本人には返さない。自分の変更を通知で受け直すと、更新が回り続けるため。
      const to = [...apps.values()].filter((a) => a.id !== source && a.subscribes.includes(name) && deliverable(a.id)).map((a) => a.id);
      const rev = resource === undefined ? undefined : resources.get(resource)?.rev;
      broadcast({ kind: 'event', name, source, ...(resource === undefined ? {} : { resource }), ...(rev === undefined ? {} : { rev }), to });
      return { ok: true, to };
    },
    /** 画面の接続。since があれば続きを送る。返すのは切断の関数。 */
    connect: (send: (m: BusMessage) => void, since?: BusSince): (() => void) => {
      catchUp(send, since);
      clients.add(send);
      return () => void clients.delete(send);
    },
  };
};

export type Bus = ReturnType<typeof createBus>;

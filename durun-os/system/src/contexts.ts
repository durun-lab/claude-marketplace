// アプリに渡す ctx.host.contexts。読む口は資源の購読と HTTP で、どちらもホストの link を通す。
import type { ContextId, ContextsControl, ContextsHost, ContextsPatch, ContextSummary, ResourceWatcher, Unwatch } from '@durun-os/sdk';
import type { ContextsLink } from './types.ts';

type Resources = { watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => Unwatch };

export const contextsHost = (link: ContextsLink, resources: Resources): ContextsHost => ({
  list: link.list,
  watch: (w) => resources.watch('contexts', w as ResourceWatcher<unknown, unknown>),
  read: link.read,
  watchOne: (id, w) => resources.watch(`context/${id}`, w as ResourceWatcher<unknown, unknown>),
  doc: link.doc,
});

/** 資源 contexts を追い、コンテキストの名前の表を渡し続ける。枠の見出しとタスクバーに使う。 */
export const followContextNames = (resources: Resources, onNames: (names: ReadonlyMap<ContextId, string>) => void): void => {
  const names = new Map<ContextId, string>();
  const learn = (list: ContextSummary[]): void => {
    for (const c of list) names.set(c.id, c.name);
    onNames(new Map(names));
  };
  resources.watch('contexts', {
    snapshot: (v) => {
      names.clear();
      learn(v as ContextSummary[]);
    },
    delta: (p) => {
      const patch = p as ContextsPatch;
      for (const id of patch.remove) names.delete(id);
      learn(patch.upsert);
    },
  });
};

export const contextsControl = (link: ContextsLink): ContextsControl => ({ update: link.update, updateDoc: link.updateDoc, close: link.close, reopen: link.reopen, handover: (conversation, opts = {}) => link.handover(conversation, opts) });

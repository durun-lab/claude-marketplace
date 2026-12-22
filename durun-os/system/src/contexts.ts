// アプリに渡す ctx.host.contexts。読む口は資源の購読と HTTP で、どちらもホストの link を通す。
import type { ContextsControl, ContextsHost, ResourceWatcher } from '@durun-os/sdk';
import type { ContextsLink } from './types.ts';

type Resources = { watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => void };

export const contextsHost = (link: ContextsLink, resources: Resources): ContextsHost => ({
  list: link.list,
  watch: (w) => resources.watch('contexts', w as ResourceWatcher<unknown, unknown>),
  read: link.read,
  watchOne: (id, w) => resources.watch(`context/${id}`, w as ResourceWatcher<unknown, unknown>),
  doc: link.doc,
});

export const contextsControl = (link: ContextsLink): ContextsControl => ({ close: link.close, reopen: link.reopen, handover: (conversation, opts = {}) => link.handover(conversation, opts) });

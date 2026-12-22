// アプリに渡す ctx.host.sessions。読む口は資源の購読と HTTP、書く口は HTTP だけで、どちらもホストの link を通す。
// 後の単位で入る操作は、どの単位で入るかを理由にして断る。
import type { Command, Conversation, DeliveriesPatch, Delivery, HistoryPage, HistoryPatch, ResourceWatcher, SessionsControl, SessionsHost, Unwatch } from '@durun-os/sdk';
import type { ConversationsLink } from './types.ts';

type Resources = { watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => Unwatch };

const deliveriesResource = (id: string): string => `deliveries/${id}`;

const notYet = (op: string, unit: string) => (): Promise<never> => Promise.reject(new Error(`${op} はまだ作っていません（単位 ${unit}）`));

export const sessionsHost = (link: ConversationsLink, resources: Resources): SessionsHost => ({
  list: link.list,
  watch: (w) => resources.watch('conversations', w as ResourceWatcher<unknown, unknown>),
  history: {
    page: (id, opts = {}) => link.page(id, opts),
    watch: (id, w: ResourceWatcher<HistoryPage, HistoryPatch>) => resources.watch(`conversation/${id}`, w as ResourceWatcher<unknown, unknown>),
    branches: notYet('branches', 'A'),
  },
  // フックはまだ流れてこないので、受け手を覚えるだけにする（単位 E）。
  hooks: { on: () => undefined },
  label: async (id, key, value) => void (await link.op(id, 'label', { key, ...(value === undefined ? {} : { value }) })),
  accounts: {
    list: link.accounts,
    watch: (w) => resources.watch('accounts', w as ResourceWatcher<unknown, unknown>),
  },
});

export const sessionsControl = (link: ConversationsLink, resources: Resources): SessionsControl => ({
  start: link.start,
  send: link.send,
  // 状態の変わった送信だけが届く。購読を始めたときは、その会話の直近の送信が全量で届く。
  onDelivery: (id, fn) =>
    resources.watch(deliveriesResource(id), {
      snapshot: (all) => (all as Delivery[]).forEach(fn),
      delta: (patch) => (patch as DeliveriesPatch).upsert.forEach(fn),
    }),
  editDelivery: async (id, clientId, text) => (await link.op(id, 'edit-delivery', { clientId, text })) as Delivery,
  cancelDelivery: async (id, clientId) => (await link.op(id, 'cancel-delivery', { clientId })) as Delivery,
  commands: async (id) => (await link.op(id, 'commands')) as Command[],
  command: async (id, name, args) => (await link.op(id, 'command', { name, ...(args ? { args } : {}) })) as Delivery,
  answer: async (id, pendingId, a) => void (await link.answer(id, pendingId, a)),
  interrupt: async (id) => void (await link.interrupt(id)),
  compact: async (id, instructions) => void (await link.op(id, 'compact', instructions ? { instructions } : {})),
  clear: async (id) => void (await link.op(id, 'clear')),
  fork: async (id, opts = {}) => (await link.op(id, 'fork', opts)) as Conversation,
  rewind: async (id, opts) => (await link.op(id, 'rewind', opts)) as Conversation,
  resume: async (id) => void (await link.op(id, 'resume')),
  stop: async (id) => void (await link.op(id, 'stop')),
  archive: async (id) => void (await link.op(id, 'archive')),
  trash: async (id) => void (await link.op(id, 'trash')),
  restore: async (id) => void (await link.op(id, 'restore')),
  discard: async (id, { confirm }) => void (await link.op(id, 'discard', { confirm })),
  adopt: link.adopt,
  release: (id, opts) => link.release(id, opts.to),
  setModel: async (id, model) => void (await link.op(id, 'set-model', { model })),
  setPermissionMode: notYet('setPermissionMode', 'C'),
  switchAccount: (id, account, opts = {}) => link.switchAccount(id, account, opts),
  addAccount: link.addAccount,
  loginAccount: link.loginAccount,
  removeAccount: link.removeAccount,
});


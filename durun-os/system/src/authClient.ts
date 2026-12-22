// アプリに渡す ctx.host.auth。画面は秘密を持たない。許可の確認と要求の中継は、どちらもホストへ頼む。
import type { AuthHost, AuthManage } from '@durun-os/sdk';
import { subscription } from './subscription.ts';
import type { AuthLink } from './types.ts';

const listeners = new Set<() => void>();
let subscribed = false;

/** appId は mount の側が決めた値で、アプリは名乗れない。許可の記録の「アプリ」になる。 */
export const authHost = (link: AuthLink, app: { id: string; title: string }): AuthHost => ({
  request: (provider, scope) => link.request(app, provider, scope),
  fetch: (provider, scope, req) => link.fetch(app.id, provider, scope, req),
});

export const authManage = (link: AuthLink, register: (dispose: () => void) => void): AuthManage => {
  // ホストへの購読は画面で 1 本にし、葉ごとの購読者へ配る。
  if (!subscribed) {
    subscribed = true;
    link.onChange(() => {
      for (const fn of listeners) fn();
    });
  }
  return {
    list: () => link.list(),
    setSecret: (provider, input) => link.setSecret(provider, input),
    removeSecret: (provider) => link.removeSecret(provider),
    revoke: (grant) => link.revoke(grant),
    onChange: (fn) => {
      listeners.add(fn);
      return subscription(register, () => void listeners.delete(fn));
    },
  };
};

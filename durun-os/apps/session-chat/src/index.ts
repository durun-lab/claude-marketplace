// 古い作りのセッションのチャットを、互換のマニフェストで包む。中身はいまのダッシュボードの画面を、そのまま iframe で出す。
import { type AppModule, defineApp } from '@durun-os/sdk';
import './style.css';

const manifest = defineApp({ id: 'session-chat', title: 'セッション', icon: '💬', capabilities: ['sessions'], stateVersion: 1, defaultSize: [480, 600], compat: true });

export const sessionChatApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('session-chat');
    const head = document.createElement('div');
    head.className = 'session-chat-head';
    const select = document.createElement('select');
    select.className = 'ui-select';
    const frame = document.createElement('iframe');
    const show = (id: string | undefined): void => {
      frame.src = id ? `${ctx.host.sessions.base}/#/s/${encodeURIComponent(id)}` : 'about:blank';
    };
    select.addEventListener('change', () => {
      ctx.setIntent({ ...ctx.intent, target: select.value });
      show(select.value);
    });
    head.append(select);
    el.append(head, frame);
    show(ctx.intent.target);
    void ctx.host.sessions.list().then((list) => {
      const known = list.some((s) => s.id === ctx.intent.target);
      const options = [...(known || !ctx.intent.target ? [] : [{ id: ctx.intent.target, name: ctx.intent.target, status: '' }]), ...list];
      select.replaceChildren(
        Object.assign(document.createElement('option'), { value: '', textContent: options.length ? 'セッションを選ぶ' : 'サーバーから読めるセッションがありません' }),
        ...options.map((s) => Object.assign(document.createElement('option'), { value: s.id, textContent: `${s.name}（${s.status}）` })),
      );
      select.value = ctx.intent.target ?? '';
    });
    return { suspend: () => undefined, dispose: () => el.replaceChildren() };
  },
};

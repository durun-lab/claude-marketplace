// 古い作りのセッションのチャットを、互換のマニフェストで包む。中身はいまのダッシュボードの画面を、そのまま iframe で出す。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { type AppContext, type AppModule, defineApp, Select, type SelectOption } from '@durun-os/sdk';
import './style.css';

const manifest = defineApp({ id: 'session-chat', title: 'セッション', icon: '💬', capabilities: ['sessions'], stateVersion: 1, defaultSize: [480, 600], compat: true });

type Ctx = AppContext<typeof manifest, undefined>;

const Chat = ({ ctx }: { ctx: Ctx }) => {
  const [target, setTarget] = useState(ctx.intent.target ?? '');
  const [options, setOptions] = useState<SelectOption[]>([{ value: '', label: '読み込んでいます' }]);
  useEffect(() => {
    void ctx.host.sessions.list().then((list) => {
      const known = list.some((s) => s.id === ctx.intent.target);
      const sessions = [...(known || !ctx.intent.target ? [] : [{ id: ctx.intent.target, name: ctx.intent.target, status: '' }]), ...list];
      setOptions([
        { value: '', label: sessions.length ? 'セッションを選ぶ' : 'サーバーから読めるセッションがありません' },
        ...sessions.map((s) => ({ value: s.id, label: `${s.name}（${s.status}）` })),
      ]);
    });
  }, []);
  const choose = (id: string): void => {
    setTarget(id);
    ctx.setIntent({ ...ctx.intent, target: id });
  };
  return (
    <>
      <div class="session-chat-head">
        <Select value={target} options={options} onChange={choose} width="100%" />
      </div>
      <iframe src={target ? `${ctx.host.sessions.base}/#/s/${encodeURIComponent(target)}` : 'about:blank'} title="セッション" />
    </>
  );
};

export const sessionChatApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('session-chat');
    render(<Chat ctx={ctx} />, el);
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};

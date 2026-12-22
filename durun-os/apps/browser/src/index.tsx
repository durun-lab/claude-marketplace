// ブラウザペイン。中身はメインの WebContentsView で、この葉は道具の列と、ペインを置く場所だけを描く。
import { render } from 'preact';
import './style.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, defineApp, type PaneView, type SessionLite, TextInput } from '@durun-os/sdk';

const manifest = defineApp({ id: 'browser', title: 'ブラウザ', icon: '🌐', capabilities: ['browserPane', 'liveSessions'], stateVersion: 1, defaultSize: [720, 520],
  commands: [
    { id: 'back', title: '履歴を戻る', args: [] },
    { id: 'forward', title: '履歴を進む', args: [] },
  ],
});
type Ctx = AppContext<typeof manifest, undefined>;

const DURATIONS = [5, 30];
const TICK_MS = 1000;
const DOING: Record<string, string> = { snapshot: '読んでいます', navigate: '開いています', click: 'クリックしています', type: '入力しています', scroll: 'スクロールしています', screenshot: '撮っています' };

const remaining = (until: number, now: number): string => {
  const s = Math.max(0, Math.round((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const LendMenu = ({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) => {
  const [list, setList] = useState<SessionLite[] | undefined>();
  useEffect(() => void ctx.host.liveSessions.list().then(setList), [ctx]);
  const lend = (s: SessionLite, m: number): void => {
    ctx.host.browserPane.lend(s, m);
    onClose();
  };
  return (
    <div class="browser-lend-menu" role="menu">
      <div class="browser-menu-title">このペインをセッションに貸す</div>
      {!list && <div class="browser-menu-note">読み込んでいます…</div>}
      {list?.length === 0 && <div class="browser-menu-note">サーバーからセッションを読めません。</div>}
      {list?.map((s) => (
        <div class="browser-menu-row" key={s.id}>
          <span class="browser-menu-name">{s.name}</span>
          {DURATIONS.map((m) => (
            <Button onClick={() => lend(s, m)}>
              {m} 分
            </Button>
          ))}
        </div>
      ))}
      <Button onClick={onClose}>
        閉じる
      </Button>
    </div>
  );
};

const LeaseBar = ({ v, ctx }: { v: PaneView; ctx: Ctx }) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  if (!v.lease) return null;
  return (
    <div class={`browser-lease-bar${v.agentDoing ? ' busy' : ''}`}>
      <span>
        {v.lease.sessionName} に貸しています（残り {remaining(v.lease.expiresAt, now)}）{v.agentDoing ? ` — ${DOING[v.agentDoing] ?? v.agentDoing}` : ''}
      </span>
      <Button onClick={() => ctx.host.browserPane.revoke()}>
        返してもらう
      </Button>
    </div>
  );
};

const View = ({ ctx }: { ctx: Ctx }) => {
  const [v, setV] = useState<PaneView | undefined>();
  const [address, setAddress] = useState(ctx.intent.target ?? '');
  const [menu, setMenu] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ctx.host.browserPane.onView((next) => {
      setV(next);
      if (!document.activeElement?.closest('.browser-address')) setAddress(next.url);
    });
    if (slot.current) ctx.host.browserPane.attach(slot.current);
  }, [ctx]);
  const pane = ctx.host.browserPane;
  return (
    <div class={`browser${v?.lease ? ' leased' : ''}`}>
      <div class="browser-toolbar">
        <Button compact disabled={!v?.canGoBack} onClick={() => pane.history('back')}>
          ←
        </Button>
        <Button compact disabled={!v?.canGoForward} onClick={() => pane.history('forward')}>
          →
        </Button>
        <Button compact onClick={() => pane.history('reload')}>
          {v?.loading ? '×' : '⟳'}
        </Button>
        <div class="browser-address">
          <TextInput value={address} onInput={setAddress} onEnter={(url) => pane.navigate(url)} />
        </div>
        {!v?.lease && (
          <Button onClick={() => setMenu(!menu)}>
            セッションに貸す ▾
          </Button>
        )}
        {menu && <LendMenu ctx={ctx} onClose={() => setMenu(false)} />}
      </div>
      {v && <LeaseBar v={v} ctx={ctx} />}
      <div class="browser-pane-slot" ref={slot} />
    </div>
  );
};

export const browserApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el, ctx) => {
    // マウスの戻る・進むは、ペインの履歴があるときだけ効かせる（無いときは何もしない）。
    let view: PaneView | undefined;
    ctx.host.browserPane.onView((v) => {
      view = v;
      ctx.statesChanged();
    });
    const go = (op: 'back' | 'forward', can: boolean | undefined): boolean => {
      if (can) ctx.host.browserPane.history(op);
      return !!can;
    };
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el), commands: { back: () => go('back', view?.canGoBack), forward: () => go('forward', view?.canGoForward) }, states: { back: () => ({ on: !!view?.canGoBack }), forward: () => ({ on: !!view?.canGoForward }) } };
  },
};

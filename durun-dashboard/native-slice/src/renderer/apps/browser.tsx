// ブラウザペイン。中身はメインの WebContentsView で、この葉は道具の列と、ペインを置く場所だけを描く。
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PaneView, SessionLite } from '../../shared.ts';
import { type AppContext, type AppModule, defineApp } from '../system.ts';

const manifest = defineApp({ id: 'browser', title: 'ブラウザ', icon: '🌐', capabilities: ['browserPane', 'sessions'], stateVersion: 1, defaultSize: [720, 520] });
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
  useEffect(() => void ctx.host.sessions.list().then(setList), [ctx]);
  const lend = (s: SessionLite, m: number): void => {
    ctx.host.browserPane.lend(s, m);
    onClose();
  };
  return (
    <div class="menu lend-menu" role="menu">
      <div class="menu-title">このペインをセッションに貸す</div>
      {!list && <div class="menu-note">読み込んでいます…</div>}
      {list?.length === 0 && <div class="menu-note">サーバーからセッションを読めません。</div>}
      {list?.map((s) => (
        <div class="menu-row" key={s.id}>
          <span class="menu-name">{s.name}</span>
          {DURATIONS.map((m) => (
            <button type="button" class="btn small" onClick={() => lend(s, m)}>
              {m} 分
            </button>
          ))}
        </div>
      ))}
      <button type="button" class="btn small" onClick={onClose}>
        閉じる
      </button>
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
    <div class={`lease-bar${v.agentDoing ? ' busy' : ''}`}>
      <span>
        {v.lease.sessionName} に貸しています（残り {remaining(v.lease.expiresAt, now)}）{v.agentDoing ? ` — ${DOING[v.agentDoing] ?? v.agentDoing}` : ''}
      </span>
      <button type="button" class="btn small" onClick={() => ctx.host.browserPane.revoke()}>
        返してもらう
      </button>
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
      if (document.activeElement?.className !== 'address') setAddress(next.url);
    });
    if (slot.current) ctx.host.browserPane.attach(slot.current);
  }, [ctx]);
  const pane = ctx.host.browserPane;
  return (
    <div class={`browser${v?.lease ? ' leased' : ''}`}>
      <div class="toolbar">
        <button type="button" class="btn small" disabled={!v?.canGoBack} onClick={() => pane.history('back')}>
          ←
        </button>
        <button type="button" class="btn small" disabled={!v?.canGoForward} onClick={() => pane.history('forward')}>
          →
        </button>
        <button type="button" class="btn small" onClick={() => pane.history('reload')}>
          {v?.loading ? '×' : '⟳'}
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pane.navigate(address);
          }}
        >
          <input class="address" value={address} onInput={(e) => setAddress(e.currentTarget.value)} />
        </form>
        {!v?.lease && (
          <button type="button" class="btn small" onClick={() => setMenu(!menu)}>
            セッションに貸す ▾
          </button>
        )}
        {menu && <LendMenu ctx={ctx} onClose={() => setMenu(false)} />}
      </div>
      {v && <LeaseBar v={v} ctx={ctx} />}
      <div class="pane-slot" ref={slot} />
    </div>
  );
};

export const browserApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el, ctx) => {
    render(<View ctx={ctx} />, el);
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};

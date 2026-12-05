import { render } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Metrics, MockApi, OverlayAction, OverlayKind, OverlayMode, SessionLite, TabsState } from '../shared.ts';

declare global {
  interface Window {
    mock: MockApi;
  }
}

const api = window.mock;
const isOverlay = new URLSearchParams(location.search).has('overlay');

const MODE_LABEL: Record<OverlayMode, string> = { A: 'A スクショ', B: 'B なし', C: 'C 子窓' };
const MIN_CHAT_W = 160;

const StartMenu = ({ onAction }: { onAction: (a: OverlayAction) => void }) => (
  <div class="menu" onClick={(e) => e.stopPropagation()}>
    <div class="menu-head">Durun</div>
    <div class="menu-body">
      <button class="menu-item" onClick={() => onAction('notify')}>回答待ちを通知</button>
      <button class="menu-item" onClick={() => onAction('open-dialog')}>確認ダイアログを開く</button>
      <button class="menu-item" onClick={() => onAction('open-url')}>ブラウザで example.org を新しいタブに開く</button>
      <hr class="menu-sep" />
      <button class="menu-item" onClick={() => onAction('close')}>閉じる</button>
    </div>
    <div class="menu-foot">ダミーのメニュー</div>
  </div>
);

const ConfirmDialog = ({ onAction }: { onAction: (a: OverlayAction) => void }) => (
  <div class="backdrop" onClick={() => onAction('cancel')}>
    <div class="dialog" onClick={(e) => e.stopPropagation()}>
      <div class="title"><span>確認</span></div>
      <div class="dialog-text"><div class="dialog-icon">?</div><div>この内容をセッションへ送信しますか？</div></div>
      <div class="dialog-actions">
        <button class="btn" onClick={() => onAction('ok')}>OK</button>
        <button class="btn" onClick={() => onAction('cancel')}>キャンセル</button>
      </div>
    </div>
  </div>
);

/** 子ウィンドウ（モード C）に描く、メニューとダイアログだけの透明なページ。 */
const OverlayApp = () => {
  const [kind, setKind] = useState<OverlayKind | null>(null);
  useEffect(() => {
    document.body.classList.add('overlay');
    api.overlay.onShow(setKind);
    api.overlay.ready();
  }, []);
  return (
    <div class="overlay-root" onClick={() => api.overlay.sendAction('close')}>
      {kind === 'menu' && <StartMenu onAction={(a) => api.overlay.sendAction(a)} />}
      {kind === 'dialog' && <ConfirmDialog onAction={(a) => api.overlay.sendAction(a)} />}
    </div>
  );
};

const Clock = () => {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span>{now.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</span>;
};

const App = () => {
  const [mode, setMode] = useState<OverlayMode>('A');
  const [open, setOpen] = useState<OverlayKind | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [chatW, setChatW] = useState(300);
  const [sessions, setSessions] = useState<SessionLite[]>([]);
  const [live, setLive] = useState(false);
  const [selected, setSelected] = useState('');
  const [extra, setExtra] = useState<Record<string, SessionLite['messages']>>({});
  const [draft, setDraft] = useState('');
  const [tabs, setTabs] = useState<TabsState>({ tabs: [], activeId: -1 });
  const [addr, setAddr] = useState('');
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // メニューやダイアログの下になるビューを、モードに応じて扱う。A は画像に差し替える。
  const present = useCallback(async (kind: OverlayKind, m: OverlayMode = modeRef.current) => {
    if (m === 'A') {
      setShot(await api.browser.capture());
      api.browser.setVisible(false);
    }
    if (m === 'C') api.overlay.show(kind);
    setOpen(kind);
  }, []);

  const dismiss = useCallback((m: OverlayMode = modeRef.current) => {
    if (m === 'A') {
      api.browser.setVisible(true);
      setShot(null);
    }
    if (m === 'C') api.overlay.hide();
    setOpen(null);
  }, []);

  const openRef = useRef(open);
  openRef.current = open;

  const handleAction = useCallback((a: OverlayAction, fromOverlayWindow = false) => {
    const m = modeRef.current;
    if (a === 'open-dialog') {
      // メニューを閉じてからダイアログを開く。
      if (m === 'C') api.overlay.show('dialog');
      setOpen('dialog');
      return;
    }
    if (a === 'notify') {
      const s = sessionsRef.current[1] ?? sessionsRef.current[0];
      if (s) api.notify(s.id, s.name);
    }
    if (a === 'open-url') void api.browser.newTab('https://example.org');
    // 子ウィンドウからの操作は、main が先に子ウィンドウを隠している。
    if (fromOverlayWindow) {
      setOpen(null);
    } else {
      dismiss(m);
    }
  }, [dismiss]);

  const sessionsRef = useRef<SessionLite[]>([]);
  sessionsRef.current = sessions;

  useEffect(() => {
    void api.getSessions().then(({ sessions: list, live: isLive }) => {
      setSessions(list);
      setLive(isLive);
      setSelected(list[0]?.id ?? '');
    });
    api.browser.onTabs((s) => {
      setTabs(s);
      const active = s.tabs.find((t) => t.id === s.activeId);
      if (active) setAddr(active.url);
    });
    api.onMetrics(setMetrics);
    api.onAgentBusy(setAgentBusy);
    api.onSelectSession(setSelected);
    api.overlay.onAction((a) => handleAction(a, true));
    api.onDebug(({ mode: m, open: o }) => {
      if (m) {
        setMode(m);
        modeRef.current = m;
      }
      if (o === 'none') dismiss(m ?? modeRef.current);
      else if (o) void present(o, m ?? modeRef.current);
    });
  }, []);

  // ペインの置き場所の矩形を測り、ネイティブのビューの位置を合わせる。
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const send = (): void => {
      const r = el.getBoundingClientRect();
      api.browser.setBounds({ x: r.x, y: r.y, width: r.width, height: r.height });
    };
    const ro = new ResizeObserver(send);
    ro.observe(el);
    window.addEventListener('resize', send);
    send();
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', send);
    };
  }, []);

  const startDrag = async (e: PointerEvent): Promise<void> => {
    // ビューの上ではレンダラーに pointermove が届かないので、ドラッグ中は画像に差し替える。
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = chatW;
    setDragging(true);
    setShot(await api.browser.capture());
    api.browser.setVisible(false);
    const move = (ev: PointerEvent): void => setChatW(Math.max(MIN_CHAT_W, Math.min(window.innerWidth - 300, startW + ev.clientX - startX)));
    const up = (): void => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      setDragging(false);
      if (modeRef.current !== 'A' || !openRef.current) {
        api.browser.setVisible(true);
        setShot(null);
      }
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const send = (): void => {
    const text = draft.trim();
    if (!text || !selected) return;
    setExtra((x) => ({ ...x, [selected]: [...(x[selected] ?? []), { role: 'user', text }] }));
    setDraft('');
  };

  const session = sessions.find((s) => s.id === selected);
  const messages = [...(session?.messages ?? []), ...(extra[selected] ?? [])];
  const active = tabs.tabs.find((t) => t.id === tabs.activeId);

  return (
    <div class="desktop" onClick={() => open === 'menu' && mode !== 'C' && dismiss()}>
      <div class="area">
        <div class="win">
          <div class="title">
            <span>作業場 - Durun</span>
            <button class="tbtn">_</button><button class="tbtn">□</button><button class="tbtn close">×</button>
          </div>
          <div class="work" style={{ '--chat-w': `${chatW}px` }}>
            <section class="chat">
              <div class="chat-head">
                <select value={selected} onChange={(e) => setSelected((e.currentTarget as HTMLSelectElement).value)}>
                  {sessions.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}
                </select>
                <span class={`status ${session?.status === 'waiting' ? 'waiting' : ''}`}>{session?.status ?? '-'}</span>
              </div>
              <div class="msgs">
                {!live && <div class="msg assistant">ダッシュボード (127.0.0.1:7337) に届かないので、偽のセッションを出しています。</div>}
                {messages.map((m, i) => <div class={`msg ${m.role}`} key={i}>{m.text}</div>)}
              </div>
              {agentBusy ? <div class="agent-banner">エージェントがブラウザペインを操作中</div> : <div />}
              <div class="compose">
                <input value={draft} placeholder="メッセージを入力（どこにも送らない）" onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
                <button class="btn small" onClick={send}>送信</button>
              </div>
            </section>
            <div class={`splitter ${dragging ? 'drag' : ''}`} onPointerDown={(e) => void startDrag(e)} />
            <section class={`browser ${agentBusy ? 'agent' : ''}`}>
              <div class="tabbar">
                {tabs.tabs.map((t) => (
                  <div class={`tab ${t.id === tabs.activeId ? 'active' : ''}`} key={t.id} onClick={() => api.browser.select(t.id)}>
                    <span>{t.title}</span>
                    <button onClick={(e) => { e.stopPropagation(); api.browser.close(t.id); }}>×</button>
                  </div>
                ))}
                <button class="btn small" style={{ alignSelf: 'center' }} onClick={() => void api.browser.newTab('https://example.org')}>＋</button>
              </div>
              <div class="addrbar">
                <button class="btn small" disabled={!active?.canGoBack} onClick={() => api.browser.back()}>←</button>
                <button class="btn small" disabled={!active?.canGoForward} onClick={() => api.browser.forward()}>→</button>
                <button class="btn small" onClick={() => api.browser.reload()}>{active?.loading ? '…' : '⟳'}</button>
                <input value={addr} onInput={(e) => setAddr((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && api.browser.navigate(addr)} />
              </div>
              <div class="pane" ref={paneRef}>
                {shot && <img src={shot} alt="" />}
                {shot && !dragging && <span class="note">スクリーンショットに差し替え中</span>}
              </div>
            </section>
          </div>
        </div>
        {open === 'menu' && mode !== 'C' && <StartMenu onAction={(a) => handleAction(a)} />}
        {open === 'dialog' && mode !== 'C' && <ConfirmDialog onAction={(a) => handleAction(a)} />}
      </div>
      <div class="taskbar" onClick={(e) => e.stopPropagation()}>
        <button class={`start ${open === 'menu' ? 'open' : ''}`} onClick={() => (open ? dismiss() : void present('menu'))}>スタート</button>
        <button class="tb-btn window active">作業場 - Durun</button>
        <div class="tb-sep" />
        <div class="toggle">
          重なり:
          {(['A', 'B', 'C'] as const).map((m) => (
            <button class={`tb-btn ${mode === m ? 'active' : ''}`} key={m} onClick={() => { if (open) dismiss(); setMode(m); }}>{MODE_LABEL[m]}</button>
          ))}
        </div>
        <div class="tb-sep" />
        <button class="tb-btn" onClick={() => { const s = sessions[1] ?? sessions[0]; if (s) api.notify(s.id, s.name); }}>回答待ちを通知</button>
        <button class="tb-btn" onClick={() => void present('dialog')}>確認ダイアログ</button>
        <div class="spacer" />
        <div class="tray">
          {agentBusy && <span class="agent-dot">エージェント操作中</span>}
          {metrics && <span>起動 {metrics.startupMs}ms / {metrics.memoryMb}MB ({metrics.processes}proc)</span>}
          <Clock />
        </div>
      </div>
    </div>
  );
};

render(isOverlay ? <OverlayApp /> : <App />, document.getElementById('root')!);

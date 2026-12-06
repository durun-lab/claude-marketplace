// 端末。プロセスはサーバーが持ち、葉は xterm.js で描いてキー入力を渡すだけにする（VS Code の統合ターミナルと同じ分け方）。
// 葉を閉じてもプロセスは生きているので keepAlive は宣言しない。つなぎ直すと、サーバーが覚えている出力の末尾から描き直す。
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, defineApp, ListBox, type PtyHost, type PtyInfo } from '@durun-os/sdk';
import { exitLine, resolveTarget, rowLabel } from './model.ts';
import './xterm.css';
import './style.css';

const manifest = defineApp({ id: 'terminal', title: '端末', icon: '🖥️', capabilities: ['pty'], stateVersion: 1, defaultSize: [760, 480] });

type Ctx = AppContext<typeof manifest, undefined>;

const FONT = { fontFamily: 'Consolas, "Cascadia Mono", Menlo, monospace', fontSize: 13 };

/** 1 つの端末を描く。大きさが変わったら行と桁を数え直してサーバーへ送る。TUI は大きさの通知で描き直す。 */
const View = ({ pty, id }: { pty: PtyHost; id: string }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const term = new Terminal({ ...FONT, cursorBlink: true, scrollback: 5000 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // 解除はシステムが dispose でまとめてするので、別の端末へ移った後の受け取りはここで捨てる。
    let live = true;
    pty.attach(id, {
      data: (d) => live && term.write(d),
      exit: (code) => live && term.write(exitLine(code)),
      reset: () => live && term.reset(),
    });
    const input = term.onData((d) => pty.write(id, d));
    const resized = term.onResize(({ cols, rows }) => pty.resize(id, cols, rows));
    const refit = (): void => {
      if (el.clientWidth > 0 && el.clientHeight > 0) fit.fit();
    };
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    refit();
    // つないだ直後に大きさを送り、TUI に今の大きさで描き直させる（tmux の attach と同じ）。
    pty.resize(id, term.cols, term.rows);
    term.focus();
    return () => {
      live = false;
      ro.disconnect();
      input.dispose();
      resized.dispose();
      term.dispose();
    };
  }, [pty, id]);
  return <div class="terminal-screen" ref={box} />;
};

/** つなぐ端末を選ぶ。会話を続けている端末も、素のシェルも並べる。 */
const Picker = ({ list, onPick, onShell, error }: { list: PtyInfo[]; onPick: (id: string) => void; onShell: () => void; error: string }) => (
  <div class="terminal-picker">
    <div class="terminal-bar">
      <Button primary onClick={onShell}>
        新しいシェル
      </Button>
      <span class="terminal-note">{list.length ? '動いている端末につなぐか、新しいシェルを開きます' : '動いている端末はありません'}</span>
    </div>
    {error && <div class="terminal-error">{error}</div>}
    <ListBox items={list.map((p) => ({ id: p.id, label: rowLabel(p) }))} onSelect={onPick} />
  </div>
);

const App = ({ ctx }: { ctx: Ctx }) => {
  const pty = ctx.host.pty;
  const [list, setList] = useState<PtyInfo[] | undefined>(undefined);
  const [current, setCurrent] = useState<string | undefined>(undefined);
  const [error, setError] = useState('');
  const reload = (): Promise<PtyInfo[]> =>
    pty.list().then(
      (l) => (setList(l), l),
      (e: Error) => (setError(e.message), []),
    );
  useEffect(() => {
    void reload().then((l) => setCurrent(resolveTarget(l, ctx.intent.target)));
  }, []);
  const choose = (id: string | undefined): void => {
    setCurrent(id);
    ctx.setIntent({ ...ctx.intent, target: id });
    if (!id) void reload();
  };
  const shell = (): void => {
    pty.open({ cols: 120, rows: 30 }).then((p) => choose(p.id), (e: Error) => setError(e.message));
  };
  const info = list?.find((p) => p.id === current);
  if (!current) return list ? <Picker list={list} onPick={choose} onShell={shell} error={error} /> : <div class="terminal-note">読み込み中</div>;
  return (
    <div class="terminal-main">
      <div class="terminal-bar">
        <Button compact onClick={() => choose(undefined)}>
          一覧
        </Button>
        <span class="terminal-title">{info ? rowLabel(info) : current}</span>
        <Button compact onClick={() => void pty.kill(current).then(() => choose(undefined), (e: Error) => setError(e.message))}>
          {info?.alive === false ? '閉じる' : '端末を終える'}
        </Button>
      </div>
      {error && <div class="terminal-error">{error}</div>}
      <View pty={pty} id={current} />
    </div>
  );
};

export const terminalApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('terminal');
    render(
      <AppBoundary onError={ctx.fail}>
        <App ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};

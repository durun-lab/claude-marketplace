// セッションのチャット。会話の一覧、履歴、送信欄を、ctx.host.sessions の契約だけで描く。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, type Conversation, defineApp } from '@durun-os/sdk';
import { useAccounts, useConversations, useHistory } from './hooks.ts';
import { ownerLabel, stateLabel } from './model.ts';
import { Composer, Head, NewConversation, Ops, PendingList } from './panels.tsx';
import { ItemView } from './parts.tsx';
import './style.css';

const manifest = defineApp({ id: 'session-chat', title: 'セッション', icon: '💬', capabilities: ['sessions', 'sessions.control', 'storage'], stateVersion: 2, defaultSize: [720, 600] });

/** 新しい会話の作業フォルダを、次に開いたときも出す。 */
type ChatState = { cwd: string };
type Ctx = AppContext<typeof manifest, ChatState>;

/** 末尾に付いている間は新しい項目に追従し、上へ読み進めている間は動かさない。 */
const NEAR_BOTTOM_PX = 40;

/** 部品の ListBox は 1 行の高さに固定されているので、2 行の行は同じクラスで自前に並べる。 */
const ConversationList = ({ list, selected, onSelect }: { list: Conversation[]; selected: string; onSelect: (id: string) => void }) => (
  <div class="ui-list" role="listbox" tabIndex={0}>
    {list.map((c) => (
      <div key={c.id} class="ui-list-item session-chat-row" role="option" aria-selected={c.id === selected} onPointerDown={() => onSelect(c.id)}>
        <span class="session-chat-rowtitle">{c.title}</span>
        <span class="session-chat-rowmeta">
          {stateLabel(c)} · {ownerLabel(c)}
        </span>
      </div>
    ))}
  </div>
);

const Log = ({ ctx, id }: { ctx: Ctx; id: string }) => {
  const h = useHistory(ctx.host.sessions, id);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (pinned.current) el.scrollTo({ top: el.scrollHeight });
    else el.scrollTop += el.scrollHeight - height.current;
    height.current = el.scrollHeight;
  }, [h.items]);
  useEffect(() => {
    pinned.current = true;
  }, [id]);
  const onScroll = (): void => {
    const el = log.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  };
  const older = (): void => {
    pinned.current = false;
    h.loadOlder();
  };
  return (
    <div class="session-chat-log" ref={log} onScroll={onScroll}>
      {h.hasMore && (
        <div class="session-chat-older">
          <Button compact onClick={older} disabled={h.loading}>
            {h.loading ? '読み込み中' : '古い分を読む'}
          </Button>
        </div>
      )}
      {h.error && <div class="session-chat-error">{h.error}</div>}
      {h.items.map((i) => (
        <ItemView key={i.id} item={i} />
      ))}
    </div>
  );
};

const Pane = ({ ctx, c }: { ctx: Ctx; c: Conversation }) => {
  const [error, setError] = useState('');
  const accounts = useAccounts(ctx.host.sessions);
  return (
    <>
      <Head c={c} accounts={accounts} />
      <Ops c={c} sessions={ctx.host.sessions} fail={setError} />
      {error && <div class="session-chat-error session-chat-banner">{error}</div>}
      <Log ctx={ctx} id={c.id} />
      <PendingList c={c} sessions={ctx.host.sessions} fail={setError} />
      <Composer c={c} sessions={ctx.host.sessions} />
    </>
  );
};

const Chat = ({ ctx }: { ctx: Ctx }) => {
  const list = useConversations(ctx.host.sessions);
  const [selected, setSelected] = useState(ctx.intent.target ?? '');
  const [cwd, setCwd] = useState(ctx.state?.cwd ?? '');
  const [startError, setStartError] = useState('');
  const choose = (id: string): void => {
    setSelected(id);
    ctx.setIntent({ ...ctx.intent, target: id });
  };
  const start = (): void => {
    if (!cwd.trim()) return;
    ctx.host.storage.save({ cwd });
    ctx.host.sessions.start({ cwd: cwd.trim() }).then((c) => choose(c.id), (e: Error) => setStartError(e.message));
  };
  const conversation = list.find((c) => c.id === selected);
  return (
    <div class="session-chat-main">
      <div class="session-chat-side">
        <NewConversation cwd={cwd} setCwd={setCwd} onStart={start} error={startError} />
        <ConversationList list={list} selected={selected} onSelect={choose} />
      </div>
      <div class="session-chat-pane">{conversation ? <Pane key={conversation.id} ctx={ctx} c={conversation} /> : <div class="session-chat-head">会話を選んでください</div>}</div>
    </div>
  );
};

export const sessionChatApp: AppModule<typeof manifest, ChatState> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('session-chat');
    render(
      <AppBoundary onError={ctx.fail}>
        <Chat ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
  // 版 1 は保存値を持たなかった。
  migrate: () => undefined,
};
